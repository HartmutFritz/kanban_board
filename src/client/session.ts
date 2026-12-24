import { useCallback, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import type { Account } from '../shared/domain';
import { api, post } from './api';
import { flushPreferences } from './account-preferences';
import { store } from './store';

const PROFILE_KEY = 'teamboard:profile';

/** The last signed-in account, so the app opens offline without asking the server. */
function cachedUser(): Account | undefined {
  try {
    return z
      .object({
        id: z.uuid(),
        name: z.string(),
        email: z.email(),
        admin: z.boolean().default(false),
      })
      .parse(JSON.parse(localStorage.getItem(PROFILE_KEY) ?? 'null'));
  } catch {
    return undefined;
  }
}

/**
 * The signed-in account. It starts from the remembered profile, is confirmed by the server when
 * reachable, and follows sign-in/sign-out in other tabs.
 */
export function useSession() {
  // Each sign-in or sign-out starts a new generation; older server answers are ignored.
  const generation = useRef(0);
  const [user, setUser] = useState<Account | undefined>(cachedUser);
  const [ready, setReady] = useState(Boolean(user));
  const [reauthenticate, setReauthenticate] = useState(false);

  const authenticated = useCallback((next: Account) => {
    generation.current += 1;
    localStorage.setItem(PROFILE_KEY, JSON.stringify(next));
    setUser(next);
    setReauthenticate(false);
    setReady(true);
  }, []);

  useEffect(() => {
    let active = true;
    const started = generation.current;
    void api<Account>('/auth/me')
      .then((next) => {
        if (active && started === generation.current) authenticated(next);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setReady(true);
      });
    const changed = (event: StorageEvent) => {
      if (event.key === PROFILE_KEY) {
        generation.current += 1;
        setUser(cachedUser());
      }
    };
    window.addEventListener('storage', changed);
    return () => {
      active = false;
      window.removeEventListener('storage', changed);
    };
  }, [authenticated]);

  /**
   * Signs out after saving pending preferences. Throws a user-facing error when changes are
   * still unsynchronized, or the server cannot be reached.
   *
   * Saved changes for boards the account can no longer open cannot be reviewed, so they do not
   * block signing out. They remain in browser storage like all account-scoped data.
   */
  const signOut = useCallback(
    async (accessibleBoards: ReadonlySet<string>) => {
      if (!user) return;
      const unresolved = await store.outbox
        .where('userId')
        .equals(user.id)
        .filter((entry) => entry.status === 'pending' || accessibleBoards.has(entry.boardId))
        .count();
      if (unresolved)
        throw new Error('Synchronize or resolve your saved changes before signing out.');
      try {
        await flushPreferences(user.id);
        await api('/auth/logout', post({}));
      } catch {
        throw new Error('Connect to the server to sign out.');
      }
      generation.current += 1;
      localStorage.removeItem(PROFILE_KEY);
      setUser(undefined);
    },
    [user],
  );

  /** Stores changes to the signed-in account's own name or email. */
  const updated = useCallback((next: Account) => {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(next));
    setUser(next);
  }, []);

  return {
    user,
    updated,
    ready,
    reauthenticate,
    requestReauthentication: () => setReauthenticate(true),
    authenticated,
    signOut,
  };
}
