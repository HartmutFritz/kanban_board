import { z } from 'zod';
import { layoutChangesSchema, preferenceChangesSchema } from '../../shared/domain.js';
import { notify } from '../events.js';
import type { RouteContext } from '../http.js';
import { accountPreferences, changePreferences, layoutPreferences } from '../preferences.js';

/** The account's synchronized preferences. */
export function preferenceRoutes({ app, db, requireUser }: RouteContext) {
  // The account's synchronized preferences, as one document.
  app.get('/api/me/preferences', async (request) => {
    const user = await requireUser(request);
    return db.transaction((tx) => accountPreferences(tx, user.id));
  });
  app.post('/api/me/preferences', async (request) => {
    const user = await requireUser(request);
    const changes = preferenceChangesSchema.parse(request.body);
    return db.transaction(async (tx) => {
      // A view saved offline for a board the account has since left is dropped, so it cannot
      // block the account's other preferences forever.
      await changePreferences(tx, user.id, changes, 'skip');
      await notify(tx, { preferences: user.id });
      return accountPreferences(tx, user.id);
    });
  });
  // Earlier clients use these narrower endpoints; they write the same document.
  app.post('/api/me/preferences/dismiss-tips', async (request) => {
    const user = await requireUser(request);
    z.object({})
      .strict()
      .parse(request.body ?? {});
    await db.transaction(async (tx) => {
      await changePreferences(tx, user.id, { tipsDismissed: true });
      await notify(tx, { preferences: user.id });
    });
    return { tipsDismissed: true };
  });
  app.get('/api/me/layout', async (request) => {
    const user = await requireUser(request);
    return db.transaction((tx) => layoutPreferences(tx, user.id));
  });
  app.post('/api/me/layout', async (request) => {
    const user = await requireUser(request);
    const changes = layoutChangesSchema.parse(request.body);
    return db.transaction(async (tx) => {
      await changePreferences(tx, user.id, changes);
      await notify(tx, { preferences: user.id });
      return layoutPreferences(tx, user.id);
    });
  });
}
