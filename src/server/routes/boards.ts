import { randomUUID } from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { boardNameSchema, credentialsSchema, idSchema } from '../../shared/domain.js';
import { boards, columns, memberships, tasks, users } from '../schema.js';
import { notify } from '../events.js';
import { HttpError, type RouteContext } from '../http.js';
import {
  boardIdFrom,
  boardUpdate,
  bumpRevision,
  lockBoard,
  requireOwner,
  snapshot,
} from '../board-data.js';

/** Boards and their members. */
export function boardRoutes({ app, db, requireUser }: RouteContext) {
  app.get('/api/boards', async (request) => {
    const user = await requireUser(request);
    return db
      .select({ id: boards.id, name: boards.name, role: memberships.role })
      .from(memberships)
      .innerJoin(boards, eq(boards.id, memberships.boardId))
      .where(eq(memberships.userId, user.id))
      .orderBy(asc(boards.name));
  });
  app.post('/api/boards', async (request, reply) => {
    const user = await requireUser(request);
    const { name } = boardNameSchema.parse(request.body);
    const result = await db.transaction(async (tx) => {
      const board = { id: randomUUID(), name, revision: 0 };
      await tx.insert(boards).values(board);
      await tx.insert(memberships).values({ boardId: board.id, userId: user.id, role: 'owner' });
      await tx.insert(columns).values(
        ['Backlog', 'Doing', 'Review', 'Done'].map((column, position) => ({
          id: randomUUID(),
          boardId: board.id,
          name: column,
          position,
          role: column === 'Done' ? ('done' as const) : null,
        })),
      );
      await notify(tx, { boardId: board.id, users: [user.id] });
      return snapshot(tx, board);
    });
    return reply.code(201).send(result);
  });
  app.get('/api/boards/:boardId', async (request, reply) => {
    const user = await requireUser(request);
    const boardId = boardIdFrom(request);
    const { since, changes } = z
      .object({
        since: z.coerce.number().int().min(0).optional(),
        // Clients that understand change sets ask for them; others always get the full board.
        changes: z.enum(['1']).optional(),
      })
      .parse(request.query);
    return db.transaction(async (tx) => {
      const { board } = await lockBoard(tx, boardId, user.id, 'share');
      if (since === board.revision) return reply.code(204).send();
      return boardUpdate(tx, board, since, changes === '1');
    });
  });
  app.post('/api/boards/:boardId/members', async (request, reply) => {
    const user = await requireUser(request);
    const boardId = boardIdFrom(request);
    const { email } = z.object({ email: credentialsSchema.shape.email }).parse(request.body);
    return db.transaction(async (tx) => {
      const { board, membership } = await lockBoard(tx, boardId, user.id, 'update');
      if (membership.role !== 'owner')
        throw new HttpError(403, 'Only the board owner can add members.');
      const [member] = await tx.select().from(users).where(eq(users.email, email));
      if (!member) throw new HttpError(404, 'Ask this person to create an account first.');
      const added = await tx
        .insert(memberships)
        .values({ boardId, userId: member.id, role: 'member' })
        .onConflictDoNothing()
        .returning();
      reply.code(201);
      if (!added.length) return snapshot(tx, board);
      return snapshot(tx, await bumpRevision(tx, board, { users: [member.id] }));
    });
  });
  app.patch('/api/boards/:boardId', async (request) => {
    const user = await requireUser(request);
    const boardId = boardIdFrom(request);
    const { name } = boardNameSchema.parse(request.body);
    return db.transaction(async (tx) => {
      const { board, membership } = await lockBoard(tx, boardId, user.id, 'update');
      requireOwner(membership, 'rename the board');
      if (name === board.name) return snapshot(tx, board);
      await tx.update(boards).set({ name }).where(eq(boards.id, boardId));
      return snapshot(tx, await bumpRevision(tx, { ...board, name }, { list: true }));
    });
  });
  // Deletes the board with its columns, tasks, memberships, and receipts. Members' devices
  // learn about it on their next synchronization (the board answers 404).
  app.delete('/api/boards/:boardId', async (request, reply) => {
    const user = await requireUser(request);
    const boardId = boardIdFrom(request);
    await db.transaction(async (tx) => {
      const { membership } = await lockBoard(tx, boardId, user.id, 'update');
      requireOwner(membership, 'delete the board');
      const members = await tx
        .select({ userId: memberships.userId })
        .from(memberships)
        .where(eq(memberships.boardId, boardId));
      await tx.delete(boards).where(eq(boards.id, boardId));
      await notify(tx, { boardId, users: members.map((member) => member.userId) });
    });
    return reply.code(204).send();
  });
  // The owner removes a member, or a member leaves. Their tasks become unassigned.
  app.delete('/api/boards/:boardId/members/:userId', async (request, reply) => {
    const user = await requireUser(request);
    const boardId = boardIdFrom(request);
    const memberId = z.object({ userId: idSchema }).parse(request.params).userId;
    const leaving = memberId === user.id;
    const result = await db.transaction(async (tx) => {
      const { board, membership } = await lockBoard(tx, boardId, user.id, 'update');
      if (!leaving) requireOwner(membership, 'remove members');
      if (leaving && membership.role === 'owner')
        throw new HttpError(409, 'Make another member the owner before leaving this board.');
      const removed = await tx
        .delete(memberships)
        .where(and(eq(memberships.boardId, boardId), eq(memberships.userId, memberId)))
        .returning({ userId: memberships.userId });
      if (!removed.length) throw new HttpError(404, 'This person is not a member of the board.');
      // Unassigning is a change like any other: it gets a new field version, so an offline
      // edit of the same assignment becomes a conflict instead of silently reassigning.
      const version = randomUUID();
      const next = await bumpRevision(tx, board, { users: [memberId] });
      await tx
        .update(tasks)
        .set({
          assigneeId: null,
          version,
          fieldVersions: sql`jsonb_set(${tasks.fieldVersions}, '{assigneeId}', to_jsonb(${version}::text))`,
          revision: next.revision,
        })
        .where(and(eq(tasks.boardId, boardId), eq(tasks.assigneeId, memberId)));
      // Someone who left can no longer read the board.
      return leaving ? undefined : snapshot(tx, next);
    });
    return result ? result : reply.code(204).send();
  });
  app.put('/api/boards/:boardId/owner', async (request) => {
    const user = await requireUser(request);
    const boardId = boardIdFrom(request);
    const { userId: ownerId } = z.object({ userId: idSchema }).strict().parse(request.body);
    return db.transaction(async (tx) => {
      const { board, membership } = await lockBoard(tx, boardId, user.id, 'update');
      requireOwner(membership, 'transfer ownership');
      if (ownerId === user.id) return snapshot(tx, board);
      const promoted = await tx
        .update(memberships)
        .set({ role: 'owner' })
        .where(and(eq(memberships.boardId, boardId), eq(memberships.userId, ownerId)))
        .returning({ userId: memberships.userId });
      if (!promoted.length) throw new HttpError(404, 'This person is not a member of the board.');
      await tx
        .update(memberships)
        .set({ role: 'member' })
        .where(and(eq(memberships.boardId, boardId), eq(memberships.userId, user.id)));
      return snapshot(tx, await bumpRevision(tx, board, { list: true }));
    });
  });
}
