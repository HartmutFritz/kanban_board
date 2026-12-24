import { and, eq, gt, isNull } from 'drizzle-orm';
import type { InvitationSummary } from '../shared/domain.js';
import { tokenHash } from './auth.js';
import type { Transaction } from './database.js';
import { boards, invitations, memberships } from './schema.js';
import { HttpError } from './http.js';
import { bumpRevision } from './board-data.js';

export const invitationGone = () =>
  new HttpError(404, 'This invitation link is no longer valid. Ask the board owner for a new one.');

/**
 * Adds the account to the invitation's board and marks the invitation used. Accepting again
 * with the same account is harmless; anyone else gets 404.
 */
export const acceptInvitation = async (
  tx: Transaction,
  token: string,
  account: { id: string; email: string },
) => {
  const hash = tokenHash(token);
  const [found] = await tx
    .select({ boardId: invitations.boardId })
    .from(invitations)
    .where(eq(invitations.tokenHash, hash));
  if (!found) throw invitationGone();
  // Lock the board before the invitation, in the same order as deleting a board.
  const [board] = await tx.select().from(boards).where(eq(boards.id, found.boardId)).for('update');
  const [invitation] = await tx
    .select()
    .from(invitations)
    .where(eq(invitations.tokenHash, hash))
    .for('update');
  if (!board || !invitation) throw invitationGone();
  if (invitation.acceptedAt) {
    if (invitation.acceptedBy === account.id) return board.id;
    throw invitationGone();
  }
  if (invitation.expiresAt <= new Date()) throw invitationGone();
  if (invitation.email && invitation.email !== account.email)
    throw new HttpError(
      403,
      `This invitation is for ${invitation.email}. Sign in with that account to accept it.`,
    );
  const added = await tx
    .insert(memberships)
    .values({ boardId: board.id, userId: account.id, role: 'member' })
    .onConflictDoNothing()
    .returning();
  await tx
    .update(invitations)
    .set({ acceptedAt: new Date(), acceptedBy: account.id })
    .where(eq(invitations.id, invitation.id));
  if (added.length) await bumpRevision(tx, board, { users: [account.id] });
  return board.id;
};

export const pendingInvitations = (boardId: string) =>
  and(
    eq(invitations.boardId, boardId),
    isNull(invitations.acceptedAt),
    gt(invitations.expiresAt, new Date()),
  );
export const invitationSummary = (row: {
  id: string;
  email: string | null;
  invitedBy: string;
  createdAt: Date;
  expiresAt: Date;
}): InvitationSummary => ({
  ...row,
  createdAt: row.createdAt.toISOString(),
  expiresAt: row.expiresAt.toISOString(),
});
