import { and, eq, ne } from 'drizzle-orm';
import { accountNameSchema, emailChangeSchema, passwordChangeSchema } from '../../shared/domain.js';
import { hashPassword, verifyPassword } from '../auth.js';
import { users } from '../schema.js';
import { HttpError, type RouteContext } from '../http.js';
import { accountById, announceMemberChange, currentSession, endSessions } from '../accounts.js';

/** The signed-in account's name, email, password, and sessions. */
export function accountRoutes({
  app,
  db,
  events,
  adminEmails,
  authRateLimit,
  requireUser,
}: RouteContext) {
  const checkPassword = async (userId: string, password: string) => {
    const [row] = await db
      .select({ passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.id, userId));
    if (!row || !(await verifyPassword(password, row.passwordHash)))
      throw new HttpError(403, 'Your current password is incorrect.');
  };
  app.patch('/api/me', async (request) => {
    const user = await requireUser(request);
    const { name } = accountNameSchema.parse(request.body);
    return db.transaction(async (tx) => {
      await tx.update(users).set({ name }).where(eq(users.id, user.id));
      await announceMemberChange(tx, user.id);
      return accountById(tx, user.id);
    });
  });
  // Changing the email or password needs the current password; these routes share the sign-in
  // rate limit, so they cannot be used to guess it.
  app.put('/api/me/email', authRateLimit, async (request) => {
    const user = await requireUser(request);
    const { email, password: current } = emailChangeSchema.parse(request.body);
    await checkPassword(user.id, current);
    // Administrator addresses are granted at startup, so no account may take one over.
    if (adminEmails.has(email) && !user.admin)
      throw new HttpError(409, 'This email address cannot be used.');
    return db.transaction(async (tx) => {
      const [taken] = await tx
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.email, email), ne(users.id, user.id)));
      if (taken) throw new HttpError(409, 'An account with this email already exists.');
      await tx.update(users).set({ email }).where(eq(users.id, user.id));
      await announceMemberChange(tx, user.id);
      return accountById(tx, user.id);
    });
  });
  app.put('/api/me/password', authRateLimit, async (request) => {
    const user = await requireUser(request);
    const { currentPassword, newPassword } = passwordChangeSchema.parse(request.body);
    await checkPassword(user.id, currentPassword);
    const passwordHash = await hashPassword(newPassword);
    const ended = await db.transaction(async (tx) => {
      await tx.update(users).set({ passwordHash }).where(eq(users.id, user.id));
      // Anyone signed in with the old password is signed out; this device stays signed in.
      return endSessions(tx, user.id, currentSession(request));
    });
    for (const hash of ended) events.endSession(hash);
    return { endedSessions: ended.length };
  });
  app.post('/api/me/sessions/end-others', async (request) => {
    const user = await requireUser(request);
    const ended = await db.transaction((tx) => endSessions(tx, user.id, currentSession(request)));
    for (const hash of ended) events.endSession(hash);
    return { endedSessions: ended.length };
  });
}
