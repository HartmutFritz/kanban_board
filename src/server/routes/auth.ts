import { randomUUID } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { and, eq, gt, isNull } from 'drizzle-orm';
import {
  credentialsSchema,
  invitationTokenSchema,
  passwordResetSchema,
  registrationSchema,
} from '../../shared/domain.js';
import {
  createSession,
  hashPassword,
  needsRehash,
  SESSION_COOKIE,
  tokenHash,
  unknownAccountHash,
  verifyPassword,
} from '../auth.js';
import { passwordResets, sessions, users } from '../schema.js';
import { HttpError, type RouteContext } from '../http.js';
import { accountById, endSessions } from '../accounts.js';
import { acceptInvitation } from '../invitations.js';

/** Registration, sign-in and sign-out, and password-reset links. */
export function authRoutes({
  app,
  db,
  events,
  registration,
  secureCookies,
  authRateLimit,
  requireUser,
}: RouteContext) {
  app.get('/api/auth/options', async () => ({ registration }));
  app.post('/api/auth/register', authRateLimit, async (request, reply) => {
    const input = registrationSchema.parse(request.body);
    // An invitation lets its recipient register even while registration is closed.
    if (registration === 'closed' && !input.invitation)
      throw new HttpError(
        403,
        'This server does not accept new accounts. Ask its administrator to create one.',
      );
    const passwordHash = await hashPassword(input.password);
    const user = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(users)
        .values({ id: randomUUID(), name: input.name, email: input.email, passwordHash })
        .onConflictDoNothing({ target: users.email })
        .returning({ id: users.id, name: users.name, email: users.email, admin: users.isAdmin });
      if (!created) throw new HttpError(409, 'An account with this email already exists.');
      // The account exists only if the invitation is accepted with it.
      if (input.invitation) await acceptInvitation(tx, input.invitation, created);
      return created;
    });
    await createSession(db, user.id, reply, secureCookies);
    return reply.code(201).send(user);
  });
  app.post('/api/auth/login', authRateLimit, async (request, reply) => {
    const input = credentialsSchema.parse(request.body);
    const [user] = await db.select().from(users).where(eq(users.email, input.email));
    // Unknown accounts still pay for a full hash, so response time does not reveal them.
    const valid = await verifyPassword(
      input.password,
      user?.passwordHash ?? (await unknownAccountHash()),
    );
    if (!user || !valid) throw new HttpError(401, 'Email or password is incorrect.');
    if (user.disabledAt)
      throw new HttpError(403, 'This account is disabled. Contact your server administrator.');
    if (needsRehash(user.passwordHash)) {
      const passwordHash = await hashPassword(input.password);
      await db.update(users).set({ passwordHash }).where(eq(users.id, user.id));
    }
    await createSession(db, user.id, reply, secureCookies);
    return { id: user.id, name: user.name, email: user.email, admin: user.isAdmin };
  });
  app.get('/api/auth/me', async (request) => requireUser(request));
  app.post('/api/auth/logout', async (request, reply) => {
    const token = request.cookies[SESSION_COOKIE];
    if (token) {
      await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash(token)));
      events.endSession(tokenHash(token));
    }
    reply.clearCookie(SESSION_COOKIE, {
      path: '/',
      httpOnly: true,
      secure: secureCookies,
      sameSite: 'lax',
    });
    return { ok: true };
  });
  // --- Password reset links ---
  const resetGone = () =>
    new HttpError(404, 'This reset link is no longer valid. Ask your administrator for a new one.');
  const validReset = (token: string) =>
    and(
      eq(passwordResets.tokenHash, tokenHash(token)),
      isNull(passwordResets.usedAt),
      gt(passwordResets.expiresAt, new Date()),
      isNull(users.disabledAt),
    );
  const resetToken = (request: FastifyRequest) =>
    invitationTokenSchema.parse((request.params as { token?: string }).token);
  app.get('/api/password-resets/:token', authRateLimit, async (request) => {
    const token = resetToken(request);
    const [row] = await db
      .select({ name: users.name, email: users.email })
      .from(passwordResets)
      .innerJoin(users, eq(users.id, passwordResets.userId))
      .where(validReset(token));
    if (!row) throw resetGone();
    return row;
  });
  app.post('/api/password-resets/:token', authRateLimit, async (request, reply) => {
    const token = resetToken(request);
    const { password: newPassword } = passwordResetSchema.parse(request.body);
    const passwordHash = await hashPassword(newPassword);
    const { userId, ended } = await db.transaction(async (tx) => {
      const [reset] = await tx
        .select({ id: passwordResets.id, userId: passwordResets.userId })
        .from(passwordResets)
        .innerJoin(users, eq(users.id, passwordResets.userId))
        .where(validReset(token))
        .for('update', { of: passwordResets });
      if (!reset) throw resetGone();
      await tx
        .update(passwordResets)
        .set({ usedAt: new Date() })
        .where(eq(passwordResets.id, reset.id));
      await tx.update(users).set({ passwordHash }).where(eq(users.id, reset.userId));
      // Whoever knew the old password is signed out everywhere.
      return { userId: reset.userId, ended: await endSessions(tx, reset.userId) };
    });
    for (const hash of ended) events.endSession(hash);
    await createSession(db, userId, reply, secureCookies);
    return accountById(db, userId);
  });
}
