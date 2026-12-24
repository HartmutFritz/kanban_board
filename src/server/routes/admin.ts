import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  adminUserChangeSchema,
  idSchema,
  PASSWORD_RESET_HOURS,
  type AdminUser,
  type PasswordResetLink,
} from '../../shared/domain.js';
import { tokenHash } from '../auth.js';
import type { Database, Transaction } from '../database.js';
import { memberships, passwordResets, users } from '../schema.js';
import { HttpError, type RouteContext } from '../http.js';
import { endSessions } from '../accounts.js';

/** Server administration: every account, for administrators only. */
export function adminRoutes({ app, db, events, requireUser }: RouteContext) {
  const requireAdmin = async (request: FastifyRequest) => {
    const user = await requireUser(request);
    if (!user.admin) throw new HttpError(403, 'Only server administrators can do this.');
    return user;
  };
  const adminUsers = async (tx: Transaction | Database, userId?: string): Promise<AdminUser[]> => {
    const rows = await tx
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        admin: users.isAdmin,
        disabledAt: users.disabledAt,
        createdAt: users.createdAt,
        boards: sql<number>`count(${memberships.boardId})::int`,
      })
      .from(users)
      .leftJoin(memberships, eq(memberships.userId, users.id))
      .where(userId ? eq(users.id, userId) : undefined)
      .groupBy(users.id)
      .orderBy(asc(users.name), asc(users.email));
    return rows.map(({ disabledAt, createdAt, ...row }) => ({
      ...row,
      disabled: disabledAt !== null,
      createdAt: createdAt.toISOString(),
    }));
  };
  const userIdFrom = (request: FastifyRequest) =>
    z.object({ userId: idSchema }).parse(request.params).userId;
  app.get('/api/admin/users', async (request) => {
    await requireAdmin(request);
    return adminUsers(db);
  });
  app.patch('/api/admin/users/:userId', async (request) => {
    const admin = await requireAdmin(request);
    const userId = userIdFrom(request);
    const change = adminUserChangeSchema.parse(request.body);
    // Administrators cannot lock themselves out; another administrator has to do it.
    if (userId === admin.id)
      throw new HttpError(
        409,
        'You cannot change your own administrator access or account status.',
      );
    const { result, ended } = await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(users)
        .set({
          ...(change.admin !== undefined ? { isAdmin: change.admin } : {}),
          ...(change.disabled !== undefined
            ? { disabledAt: change.disabled ? new Date() : null }
            : {}),
        })
        .where(eq(users.id, userId))
        .returning({ id: users.id });
      if (!updated) throw new HttpError(404, 'This account does not exist.');
      const ended = change.disabled ? await endSessions(tx, userId) : [];
      return { result: (await adminUsers(tx, userId))[0]!, ended };
    });
    for (const hash of ended) events.endSession(hash);
    return result;
  });
  app.post('/api/admin/users/:userId/password-reset', async (request, reply) => {
    const admin = await requireAdmin(request);
    const userId = userIdFrom(request);
    const link = await db.transaction(async (tx): Promise<PasswordResetLink> => {
      const [target] = await tx
        .select({ disabledAt: users.disabledAt })
        .from(users)
        .where(eq(users.id, userId))
        .for('update');
      if (!target) throw new HttpError(404, 'This account does not exist.');
      if (target.disabledAt) throw new HttpError(409, 'Enable the account first.');
      // Only the newest link works.
      await tx
        .delete(passwordResets)
        .where(and(eq(passwordResets.userId, userId), isNull(passwordResets.usedAt)));
      const token = randomBytes(32).toString('hex');
      const expiresAt = new Date(Date.now() + PASSWORD_RESET_HOURS * 60 * 60 * 1000);
      await tx.insert(passwordResets).values({
        id: randomUUID(),
        tokenHash: tokenHash(token),
        userId,
        createdBy: admin.id,
        expiresAt,
      });
      return { token, expiresAt: expiresAt.toISOString() };
    });
    return reply.code(201).send(link);
  });
}
