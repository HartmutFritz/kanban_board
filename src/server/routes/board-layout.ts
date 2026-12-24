import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { generateNKeysBetween } from 'fractional-indexing';
import { columnLayoutSchema, labelSetSchema } from '../../shared/domain.js';
import { columns, labels, tasks } from '../schema.js';
import { HttpError, type RouteContext } from '../http.js';
import { boardIdFrom, bumpRevision, lockBoard, requireOwner, snapshot } from '../board-data.js';

/** A board's columns and labels, each saved as a whole by the owner. */
export function boardLayoutRoutes({ app, db, requireUser }: RouteContext) {
  // Renames, reorders, adds, and removes columns in one step. Tasks in a removed column move to
  // the chosen column, after its own tasks.
  app.put('/api/boards/:boardId/columns', async (request) => {
    const user = await requireUser(request);
    const boardId = boardIdFrom(request);
    const layout = columnLayoutSchema.parse(request.body);
    return db.transaction(async (tx) => {
      const { board, membership } = await lockBoard(tx, boardId, user.id, 'update');
      requireOwner(membership, 'change the columns');
      const existing = await tx
        .select()
        .from(columns)
        .where(eq(columns.boardId, boardId))
        .orderBy(asc(columns.position));
      // Earlier app versions do not know the done role; their saves keep the current one.
      if (layout.columns.every((column) => column.done === undefined)) {
        const doneId = existing.find((column) => column.role === 'done')?.id;
        for (const column of layout.columns) column.done = column.id === doneId;
      }
      const unchanged =
        existing.length === layout.columns.length &&
        existing.every(
          (column, index) =>
            column.id === layout.columns[index]!.id &&
            column.name === layout.columns[index]!.name &&
            (column.role === 'done') === Boolean(layout.columns[index]!.done),
        );
      if (unchanged) return snapshot(tx, board);
      const existingIds = new Set(existing.map((column) => column.id));
      const listed = new Set(layout.columns.map((column) => column.id));
      const added = layout.columns.filter((column) => !existingIds.has(column.id));
      if (added.length) {
        const taken = await tx
          .select({ id: columns.id })
          .from(columns)
          .where(
            inArray(
              columns.id,
              added.map((column) => column.id),
            ),
          );
        if (taken.length) throw new HttpError(409, 'Column ID is already in use.');
      }
      const removed = existing.filter((column) => !listed.has(column.id));
      const boardTasks = await tx.select().from(tasks).where(eq(tasks.boardId, boardId));
      for (const column of removed) {
        const target = layout.moveTasks[column.id];
        if (boardTasks.some((task) => task.columnId === column.id) && !listed.has(target ?? ''))
          throw new HttpError(400, `Choose a column for the tasks in “${column.name}”.`);
      }
      // Positions are unique per board. Park every column on a negative position first, so the
      // final positions can be assigned in any order.
      // The done role is unique per board too, so it is cleared and reassigned below.
      await tx
        .update(columns)
        .set({ position: sql`-1 - ${columns.position}`, role: null })
        .where(eq(columns.boardId, boardId));
      if (added.length)
        await tx.insert(columns).values(
          added.map((column, index) => ({
            id: column.id,
            boardId,
            name: column.name,
            position: -1000 - index,
          })),
        );
      const next = await bumpRevision(tx, board);
      // Moving is a change like any other: new field versions turn offline edits of the same
      // fields into conflicts instead of silently undoing the move.
      const version = randomUUID();
      const byOrder = (a: { position: string; id: string }, b: { position: string; id: string }) =>
        a.position < b.position ? -1 : a.position > b.position ? 1 : a.id < b.id ? -1 : 1;
      for (const column of removed) {
        const moving = boardTasks.filter((task) => task.columnId === column.id).sort(byOrder);
        if (!moving.length) continue;
        const target = layout.moveTasks[column.id]!;
        const last = boardTasks
          .filter((task) => task.columnId === target)
          .sort(byOrder)
          .at(-1)?.position;
        const positions = generateNKeysBetween(last ?? null, null, moving.length);
        for (const [index, task] of moving.entries()) {
          const position = positions[index]!;
          await tx
            .update(tasks)
            .set({
              columnId: target,
              position,
              version,
              fieldVersions: { ...task.fieldVersions, columnId: version, position: version },
              revision: next.revision,
            })
            .where(and(eq(tasks.boardId, boardId), eq(tasks.id, task.id)));
          // Later removals may move tasks into this column too.
          Object.assign(task, { columnId: target, position });
        }
      }
      if (removed.length)
        await tx.delete(columns).where(
          inArray(
            columns.id,
            removed.map((column) => column.id),
          ),
        );
      for (const [position, column] of layout.columns.entries())
        await tx
          .update(columns)
          .set({ name: column.name, position, role: column.done ? 'done' : null })
          .where(eq(columns.id, column.id));
      return snapshot(tx, next);
    });
  });
  // Replaces the board's labels. A removed label is taken off every task, as a change with its
  // own field version, so offline edits of those tasks' labels become conflicts.
  app.put('/api/boards/:boardId/labels', async (request) => {
    const user = await requireUser(request);
    const boardId = boardIdFrom(request);
    const { labels: wanted } = labelSetSchema.parse(request.body);
    return db.transaction(async (tx) => {
      const { board, membership } = await lockBoard(tx, boardId, user.id, 'update');
      requireOwner(membership, 'change the labels');
      const existing = await tx
        .select()
        .from(labels)
        .where(eq(labels.boardId, boardId))
        .orderBy(asc(labels.position));
      const unchanged =
        existing.length === wanted.length &&
        existing.every(
          (label, index) =>
            label.id === wanted[index]!.id &&
            label.name === wanted[index]!.name &&
            label.color === wanted[index]!.color,
        );
      if (unchanged) return snapshot(tx, board);
      const existingIds = new Set(existing.map((label) => label.id));
      const added = wanted.filter((label) => !existingIds.has(label.id));
      if (added.length) {
        const taken = await tx
          .select({ id: labels.id })
          .from(labels)
          .where(
            inArray(
              labels.id,
              added.map((label) => label.id),
            ),
          );
        if (taken.length) throw new HttpError(409, 'Label ID is already in use.');
      }
      const kept = new Set(wanted.map((label) => label.id));
      const removed = existing.filter((label) => !kept.has(label.id)).map((label) => label.id);
      const next = await bumpRevision(tx, board);
      if (removed.length) {
        const gone = new Set(removed);
        const version = randomUUID();
        const affected = (await tx.select().from(tasks).where(eq(tasks.boardId, boardId))).filter(
          (task) => task.labels.some((id) => gone.has(id)),
        );
        for (const task of affected)
          await tx
            .update(tasks)
            .set({
              labels: task.labels.filter((id) => !gone.has(id)),
              version,
              fieldVersions: { ...task.fieldVersions, labels: version },
              revision: next.revision,
            })
            .where(and(eq(tasks.boardId, boardId), eq(tasks.id, task.id)));
        await tx.delete(labels).where(inArray(labels.id, removed));
      }
      for (const [position, label] of wanted.entries())
        await tx
          .insert(labels)
          .values({ id: label.id, boardId, name: label.name, color: label.color, position })
          .onConflictDoUpdate({
            target: labels.id,
            set: { name: label.name, color: label.color, position },
          });
      return snapshot(tx, next);
    });
  });
}
