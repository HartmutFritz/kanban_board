import type { FastifyRequest } from 'fastify';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import type { Account } from '../shared/domain.js';
import { SESSION_COOKIE, tokenHash } from './auth.js';
import type { Database, Transaction } from './database.js';
import { boards, memberships, sessions, users } from './schema.js';
import { notify } from './events.js';

/** The account as its owner sees it. */
export const accountById = async (tx: Transaction | Database, userId: string): Promise<Account> => {
  const [row] = await tx
    .select({ id: users.id, name: users.name, email: users.email, admin: users.isAdmin })
    .from(users)
    .where(eq(users.id, userId));
  return row!;
};

/** Names and emails appear in member lists, so every board of the account is announced. */
export const announceMemberChange = async (tx: Transaction, userId: string) => {
  const changed = await tx
    .update(boards)
    .set({ revision: sql`${boards.revision} + 1` })
    .where(
      inArray(
        boards.id,
        tx
          .select({ id: memberships.boardId })
          .from(memberships)
          .where(eq(memberships.userId, userId)),
      ),
    )
    .returning({ id: boards.id, revision: boards.revision });
  for (const board of changed) await notify(tx, { boardId: board.id, revision: board.revision });
};

/** Ends sessions (and their push streams); `keep` is the current session's token hash. */
export const endSessions = async (tx: Transaction, userId: string, keep?: string) => {
  const ended = await tx
    .delete(sessions)
    .where(and(eq(sessions.userId, userId), keep ? ne(sessions.tokenHash, keep) : undefined))
    .returning({ tokenHash: sessions.tokenHash });
  return ended.map((session) => session.tokenHash);
};

export const currentSession = (request: FastifyRequest) =>
  tokenHash(request.cookies[SESSION_COOKIE] ?? '');
