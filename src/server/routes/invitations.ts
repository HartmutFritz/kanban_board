import { randomBytes, randomUUID } from 'node:crypto';
import { and, asc, eq, gt, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  idSchema,
  INVITATION_DAYS,
  invitationRequestSchema,
  invitationTokenSchema,
  type CreatedInvitation,
  type InvitationPreview,
} from '../../shared/domain.js';
import { tokenHash } from '../auth.js';
import { boards, invitations, users } from '../schema.js';
import { HttpError, type RouteContext } from '../http.js';
import { boardIdFrom, lockBoard, requireOwner } from '../board-data.js';
import {
  acceptInvitation,
  invitationGone,
  pendingInvitations,
  invitationSummary,
} from '../invitations.js';

/** Invitation links to a board. */
export function invitationRoutes({ app, db, authRateLimit, requireUser }: RouteContext) {
  app.post('/api/boards/:boardId/invitations', async (request, reply) => {
    const user = await requireUser(request);
    const boardId = boardIdFrom(request);
    const { email } = invitationRequestSchema.parse(request.body ?? {});
    const created = await db.transaction(async (tx) => {
      const { membership } = await lockBoard(tx, boardId, user.id, 'update');
      requireOwner(membership, 'invite people');
      const [{ count }] = (await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(invitations)
        .where(pendingInvitations(boardId))) as [{ count: number }];
      if (count >= 50)
        throw new HttpError(409, 'This board has 50 open invitations. Revoke some first.');
      const token = randomBytes(32).toString('hex');
      const now = new Date();
      const [row] = await tx
        .insert(invitations)
        .values({
          id: randomUUID(),
          tokenHash: tokenHash(token),
          boardId,
          invitedBy: user.id,
          email: email ?? null,
          createdAt: now,
          expiresAt: new Date(now.getTime() + INVITATION_DAYS * 24 * 60 * 60 * 1000),
        })
        .returning();
      return {
        ...invitationSummary({ ...row!, invitedBy: user.name }),
        token,
      } satisfies CreatedInvitation;
    });
    return reply.code(201).send(created);
  });
  app.get('/api/boards/:boardId/invitations', async (request) => {
    const user = await requireUser(request);
    const boardId = boardIdFrom(request);
    return db.transaction(async (tx) => {
      const { membership } = await lockBoard(tx, boardId, user.id, 'share');
      requireOwner(membership, 'see invitations');
      const rows = await tx
        .select({
          id: invitations.id,
          email: invitations.email,
          invitedBy: users.name,
          createdAt: invitations.createdAt,
          expiresAt: invitations.expiresAt,
        })
        .from(invitations)
        .innerJoin(users, eq(users.id, invitations.invitedBy))
        .where(pendingInvitations(boardId))
        .orderBy(asc(invitations.createdAt));
      return rows.map(invitationSummary);
    });
  });
  app.delete('/api/boards/:boardId/invitations/:invitationId', async (request, reply) => {
    const user = await requireUser(request);
    const boardId = boardIdFrom(request);
    const { invitationId } = z.object({ invitationId: idSchema }).parse(request.params);
    await db.transaction(async (tx) => {
      const { membership } = await lockBoard(tx, boardId, user.id, 'update');
      requireOwner(membership, 'revoke invitations');
      const revoked = await tx
        .delete(invitations)
        .where(
          and(
            eq(invitations.id, invitationId),
            eq(invitations.boardId, boardId),
            isNull(invitations.acceptedAt),
          ),
        )
        .returning({ id: invitations.id });
      if (!revoked.length) throw new HttpError(404, 'This invitation was already used or revoked.');
    });
    return reply.code(204).send();
  });
  // Anyone with the link may see which board it is for; tokens cannot be guessed, and the
  // sign-in rate limit applies.
  app.get('/api/invitations/:token', authRateLimit, async (request): Promise<InvitationPreview> => {
    const token = invitationTokenSchema.parse((request.params as { token?: string }).token);
    const [row] = await db
      .select({
        boardName: boards.name,
        invitedBy: users.name,
        email: invitations.email,
        expiresAt: invitations.expiresAt,
      })
      .from(invitations)
      .innerJoin(boards, eq(boards.id, invitations.boardId))
      .innerJoin(users, eq(users.id, invitations.invitedBy))
      .where(
        and(
          eq(invitations.tokenHash, tokenHash(token)),
          isNull(invitations.acceptedAt),
          gt(invitations.expiresAt, new Date()),
        ),
      );
    if (!row) throw invitationGone();
    return { ...row, expiresAt: row.expiresAt.toISOString() };
  });
  app.post('/api/invitations/:token/accept', async (request) => {
    const user = await requireUser(request);
    const token = invitationTokenSchema.parse((request.params as { token?: string }).token);
    const boardId = await db.transaction((tx) => acceptInvitation(tx, token, user));
    return { boardId };
  });
}
