import type { FastifyRequest } from 'fastify';
import { and, asc, eq, gt, inArray, ne } from 'drizzle-orm';
import { z } from 'zod';
import {
  evaluateOperation,
  idSchema,
  projectOperation,
  type BoardChanges,
  type BoardRead,
  type BoardSnapshot,
  type BoardUpdate,
  type Operation,
  type Receipt,
  type Task,
} from '../shared/domain.js';
import type { Transaction } from './database.js';
import {
  boards,
  columns,
  labels,
  memberships,
  operations,
  tasks,
  taskTombstones,
  users,
} from './schema.js';
import { notify, type BoardNotice } from './events.js';
import { HttpError } from './http.js';

export const boardIdFrom = (request: FastifyRequest) =>
  z.object({ boardId: idSchema }).parse(request.params).boardId;

export async function lockBoard(
  tx: Transaction,
  boardId: string,
  userId: string,
  mode: 'share' | 'update',
) {
  const [board] = await tx.select().from(boards).where(eq(boards.id, boardId)).for(mode);
  const [membership] = await tx
    .select()
    .from(memberships)
    .where(and(eq(memberships.boardId, boardId), eq(memberships.userId, userId)));
  if (!board || !membership)
    throw new HttpError(404, 'Board not found or access has been removed.');
  return { board, membership };
}

type BoardRow = Pick<typeof boards.$inferSelect, 'id' | 'name' | 'revision'>;
const taskFrom = ({ boardId: _, revision: __, ...task }: typeof tasks.$inferSelect): Task => task;

/** Columns and members: small, and part of every board read. */
async function boardStructure(tx: Transaction, boardId: string) {
  const boardColumns = (
    await tx
      .select({
        id: columns.id,
        name: columns.name,
        position: columns.position,
        role: columns.role,
      })
      .from(columns)
      .where(eq(columns.boardId, boardId))
      .orderBy(asc(columns.position))
  ).map(({ role, ...column }) => ({ ...column, done: role === 'done' }));
  const members = await tx
    .select({ id: users.id, name: users.name, email: users.email, role: memberships.role })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.boardId, boardId))
    // Swimlanes and keyboard navigation follow this order, so it must be stable.
    .orderBy(asc(users.name), asc(users.id));
  const boardLabels = await tx
    .select({ id: labels.id, name: labels.name, color: labels.color })
    .from(labels)
    .where(eq(labels.boardId, boardId))
    .orderBy(asc(labels.position));
  return { columns: boardColumns, members, labels: boardLabels };
}

export async function snapshot(tx: Transaction, board: BoardRow): Promise<BoardSnapshot> {
  const boardTasks = await tx.select().from(tasks).where(eq(tasks.boardId, board.id));
  return {
    id: board.id,
    name: board.name,
    revision: board.revision,
    ...(await boardStructure(tx, board.id)),
    tasks: boardTasks.map(taskFrom),
  };
}

async function changesSince(
  tx: Transaction,
  board: BoardRow,
  since: number,
): Promise<BoardChanges> {
  const changed = await tx
    .select()
    .from(tasks)
    .where(and(eq(tasks.boardId, board.id), gt(tasks.revision, since)));
  const deleted = await tx
    .select({ taskId: taskTombstones.taskId })
    .from(taskTombstones)
    .where(and(eq(taskTombstones.boardId, board.id), gt(taskTombstones.revision, since)));
  return {
    kind: 'changes',
    id: board.id,
    since,
    revision: board.revision,
    name: board.name,
    ...(await boardStructure(tx, board.id)),
    tasks: changed.map(taskFrom),
    deletedTaskIds: deleted.map((row) => row.taskId),
  };
}

/**
 * The board for a client at revision `since`: the changes since then when they are complete,
 * otherwise the full board, flagged as a reset when the client is ahead of the server (the
 * database was restored from an older backup).
 */
export async function boardUpdate(
  tx: Transaction,
  board: typeof boards.$inferSelect,
  since: number | undefined,
  allowChanges: boolean,
): Promise<BoardUpdate> {
  if (allowChanges && since !== undefined && since <= board.revision && since >= board.historyFrom)
    return changesSince(tx, board, since);
  const full: BoardRead = await snapshot(tx, board);
  if (since !== undefined && since > board.revision) full.reset = true;
  return full;
}

/**
 * Applies operations in order against one locked board. Retried operation IDs return their
 * stored receipt. An ID already used by another account or board either fails the request
 * (`fail`, the single-operation endpoint) or gets a rejected receipt (`reject`, batches).
 */
export async function applyOperations(
  tx: Transaction,
  boardId: string,
  userId: string,
  batch: Operation[],
  foreignId: 'fail' | 'reject',
): Promise<{ receipts: Receipt[]; snapshot: BoardSnapshot; board: typeof boards.$inferSelect }> {
  // The board lock serializes writers, including concurrent retries of the same operation.
  const { board } = await lockBoard(tx, boardId, userId, 'update');
  const known = new Map(
    (
      await tx
        .select()
        .from(operations)
        .where(
          inArray(
            operations.id,
            batch.map((operation) => operation.id),
          ),
        )
    ).map((row) => [row.id, row]),
  );
  const created = batch.flatMap((operation) =>
    operation.type === 'create' ? [operation.taskId] : [],
  );
  // Task IDs are global. Never let a create reuse the ID of a task on another board.
  const elsewhere = new Set(
    created.length
      ? (
          await tx
            .select({ id: tasks.id })
            .from(tasks)
            .where(and(inArray(tasks.id, created), ne(tasks.boardId, boardId)))
        ).map((row) => row.id)
      : [],
  );
  const initial = await snapshot(tx, board);
  let current = initial;
  const receipts: Receipt[] = [];
  const stored: (typeof operations.$inferInsert)[] = [];
  const touched = new Set<string>();
  for (const operation of batch) {
    const existing = known.get(operation.id);
    if (existing) {
      if (existing.boardId === boardId && existing.userId === userId)
        receipts.push(existing.receipt);
      else if (foreignId === 'fail') throw new HttpError(409, 'Operation ID is already in use.');
      else
        receipts.push({
          operationId: operation.id,
          status: 'rejected',
          message: 'Operation ID is already in use.',
        });
      continue;
    }
    let receipt = evaluateOperation(current, operation);
    if (operation.type === 'create' && elsewhere.has(operation.taskId))
      receipt = {
        operationId: operation.id,
        status: 'rejected',
        message: 'This task ID is already in use.',
      };
    if (receipt.status === 'applied') {
      current = projectOperation(current, operation);
      touched.add(operation.taskId);
    }
    const row = { id: operation.id, boardId, userId, receipt };
    // A repeated ID later in the same batch is answered like a retry.
    known.set(operation.id, { ...row, createdAt: new Date() });
    stored.push(row);
    receipts.push(receipt);
  }
  if (touched.size) {
    // Write each task's final state once, however many operations touched it.
    // Each write records the new revision, so change sets can find it.
    const revision = board.revision + 1;
    const before = new Map(initial.tasks.map((task) => [task.id, task]));
    const after = new Map(current.tasks.map((task) => [task.id, task]));
    for (const id of touched) {
      const task = after.get(id);
      if (!task) {
        if (!before.has(id)) continue;
        await tx.delete(tasks).where(and(eq(tasks.boardId, boardId), eq(tasks.id, id)));
        await tx
          .insert(taskTombstones)
          .values({ boardId, taskId: id, revision })
          .onConflictDoUpdate({
            target: [taskTombstones.boardId, taskTombstones.taskId],
            set: { revision, deletedAt: new Date() },
          });
      } else if (!before.has(id)) await tx.insert(tasks).values({ ...task, boardId, revision });
      else
        await tx
          .update(tasks)
          .set({ ...task, revision })
          .where(and(eq(tasks.boardId, boardId), eq(tasks.id, id)));
    }
    current = { ...current, revision };
    await tx.update(boards).set({ revision }).where(eq(boards.id, boardId));
    await notify(tx, { boardId, revision });
  }
  if (stored.length) await tx.insert(operations).values(stored);
  return { receipts, snapshot: current, board: { ...board, revision: current.revision } };
}

export const requireOwner = (membership: typeof memberships.$inferSelect, action: string) => {
  if (membership.role !== 'owner') throw new HttpError(403, `Only the board owner can ${action}.`);
};

/** Raises the board's revision and announces it to members (and `notice.users`). */
export const bumpRevision = async (
  tx: Transaction,
  board: typeof boards.$inferSelect,
  notice: Pick<BoardNotice, 'list' | 'users'> = {},
) => {
  const next = { ...board, revision: board.revision + 1 };
  await tx.update(boards).set({ revision: next.revision }).where(eq(boards.id, board.id));
  await notify(tx, { ...notice, boardId: board.id, revision: next.revision });
  return next;
};
