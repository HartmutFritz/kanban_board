import { z } from 'zod';
import {
  idSchema,
  operationBatchSchema,
  operationSchema,
  type BatchResult,
} from '../../shared/domain.js';
import { SESSION_COOKIE, tokenHash } from '../auth.js';
import { HttpError, type RouteContext } from '../http.js';
import { applyOperations, boardIdFrom, boardUpdate } from '../board-data.js';

/** Synchronization: queued changes in, change hints out. */
export function syncRoutes({ app, db, events, requireUser }: RouteContext) {
  // Push notifications: a long-lived stream of hints that boards, the board list, or
  // preferences changed. Browsers fetch the actual changes through the normal API.
  app.get('/api/events', async (request, reply) => {
    const user = await requireUser(request);
    // EventSource cannot send headers, so the expected account comes as a query parameter.
    const { user: expected } = z.object({ user: idSchema.optional() }).parse(request.query);
    if (expected && expected !== user.id)
      throw new HttpError(401, 'The signed-in account changed.');
    const hash = tokenHash(request.cookies[SESSION_COOKIE]!);
    reply.hijack();
    if (!events.open(user.id, hash, reply.raw, reply.getHeaders()))
      reply.raw
        .writeHead(429, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ message: 'Too many open connections for this account.' }));
  });
  app.post('/api/boards/:boardId/operations', async (request) => {
    const user = await requireUser(request);
    const boardId = boardIdFrom(request);
    const operation = operationSchema.parse(request.body);
    // Earlier clients send operations one at a time and expect the full board back.
    const result = await db.transaction((tx) =>
      applyOperations(tx, boardId, user.id, [operation], 'fail'),
    );
    return { receipt: result.receipts[0]!, snapshot: result.snapshot };
  });
  // Up to OPERATION_BATCH_LIMIT queued changes in one transaction and one response. Each change
  // still gets its own receipt, so one conflict or refusal does not affect the others.
  app.post(
    '/api/boards/:boardId/operations/batch',
    { bodyLimit: 1024 * 1024 },
    async (request): Promise<BatchResult> => {
      const user = await requireUser(request);
      const boardId = boardIdFrom(request);
      const { operations: batch, since } = operationBatchSchema.parse(request.body);
      return db.transaction(async (tx) => {
        const { receipts, board } = await applyOperations(tx, boardId, user.id, batch, 'reject');
        const update = await boardUpdate(tx, board, since, since !== undefined);
        return 'kind' in update ? { receipts, changes: update } : { receipts, snapshot: update };
      });
    },
  );
}
