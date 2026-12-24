import { useCallback, useEffect, useMemo, useState } from 'react';
import { z } from 'zod';
import {
  accountPreferencesSchema,
  preferenceChangesSchema,
  type AccountPreferences,
  type BoardView,
  type PreferenceChanges,
  type FormField,
  type FormFields,
  type Shortcuts,
} from '../shared/domain';
import { api, ApiError, post } from './api';
import {
  accountPreferencesKey,
  layoutKey,
  readPreference,
  SIDEBAR_KEY,
  tipsDismissedKey,
  TIP_COUNT,
  tipsProgressKey,
  usePreference,
  writePreference,
} from './preferences';
import { useResume } from './resume';

/**
 * The account's synchronized preferences, cached per user in browser storage.
 *
 * Changes apply locally at once and are marked pending with a fresh token. Synchronization
 * sends pending values, adopts the server document, and clears a pending mark only if its token
 * is unchanged, so a choice made while a save is in flight is never overwritten.
 *
 * Pending keys name one preference: a top-level field, `boardViews:<boardId>`,
 * `laneOrders:<boardId>`, or `shortcuts:<action>`.
 */
const cacheSchema = accountPreferencesSchema.extend({
  pending: z.record(z.string(), z.string()),
  /** The server document has been downloaded at least once on this device. */
  downloaded: z.boolean(),
});
type Cache = z.infer<typeof cacheSchema>;
type Scalar = Exclude<
  keyof AccountPreferences,
  'boardViews' | 'shortcuts' | 'laneOrders' | 'formFields'
>;
const FORM_FIELD = 'formFields:';
const BOARD_VIEW = 'boardViews:';
const LANE_ORDER = 'laneOrders:';
const SHORTCUT = 'shortcuts:';
const emptyCache = (): Cache => ({
  sidebarCollapsed: null,
  boardViews: {},
  tipsDismissed: false,
  shortcuts: {},
  laneOrders: {},
  vimMode: false,
  vimConfig: '',
  formFields: {},
  pending: {},
  downloaded: false,
});
const inFlight = new Map<string, Promise<void>>();

function decodeCache(raw: string): Cache {
  try {
    return cacheSchema.parse(JSON.parse(raw));
  } catch {
    return emptyCache();
  }
}
function readCache(userId: string) {
  importLegacyPreferences(userId);
  return decodeCache(readPreference(accountPreferencesKey(userId), ''));
}
function saveCache(userId: string, cache: Cache) {
  const raw = JSON.stringify(cache);
  if (readPreference(accountPreferencesKey(userId), '') !== raw)
    writePreference(accountPreferencesKey(userId), raw);
}

function valueOf(preferences: AccountPreferences, key: string) {
  if (key.startsWith(BOARD_VIEW)) return preferences.boardViews[key.slice(BOARD_VIEW.length)];
  if (key.startsWith(LANE_ORDER)) return preferences.laneOrders[key.slice(LANE_ORDER.length)];
  if (key.startsWith(FORM_FIELD))
    return preferences.formFields[key.slice(FORM_FIELD.length) as FormField];
  if (key.startsWith(SHORTCUT))
    return preferences.shortcuts[key.slice(SHORTCUT.length) as keyof Shortcuts];
  return preferences[key as Scalar];
}
function assign(target: PreferenceChanges | AccountPreferences, key: string, value: unknown) {
  if (key.startsWith(BOARD_VIEW))
    (target.boardViews ??= {})[key.slice(BOARD_VIEW.length)] = value as BoardView;
  else if (key.startsWith(LANE_ORDER))
    (target.laneOrders ??= {})[key.slice(LANE_ORDER.length)] = value as string[];
  else if (key.startsWith(FORM_FIELD))
    (target.formFields ??= {})[key.slice(FORM_FIELD.length) as FormField] = value as boolean;
  else if (key.startsWith(SHORTCUT))
    (target.shortcuts ??= {})[key.slice(SHORTCUT.length) as keyof Shortcuts] = value as
      string | null;
  else (target as Record<string, unknown>)[key] = value;
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** Moves preferences from the storage formats of earlier versions into the account cache. */
function importLegacyPreferences(userId: string) {
  if (readPreference(accountPreferencesKey(userId), '')) return;
  const cache = emptyCache();
  const layout = z
    .object({
      sidebarCollapsed: z.boolean().nullable(),
      boardViews: z.record(z.string(), z.enum(['board', 'lanes'])),
      pending: z.record(z.string(), z.string()),
    })
    .safeParse(parseJson(readPreference(layoutKey(userId), 'null')));
  if (layout.success) {
    // The previous layout cache keyed pending board views by board ID alone.
    cache.sidebarCollapsed = layout.data.sidebarCollapsed;
    cache.boardViews = layout.data.boardViews;
    for (const [field, token] of Object.entries(layout.data.pending))
      cache.pending[field === 'sidebarCollapsed' ? field : BOARD_VIEW + field] = token;
  } else {
    const selectedId = readPreference(`teamboard:selected:${userId}`, '');
    const ownerKey = 'teamboard:legacy-layout-owner';
    const owner = readPreference(ownerKey, '');
    // The oldest view setting was global, so only the last selected board can be migrated.
    // Claim device-wide preferences once, rather than copying them to other accounts.
    if (z.uuid().safeParse(selectedId).success && (!owner || owner === userId)) {
      const sidebar = readPreference(SIDEBAR_KEY, '');
      if (sidebar === 'true' || sidebar === 'false') {
        cache.sidebarCollapsed = sidebar === 'true';
        cache.pending.sidebarCollapsed = crypto.randomUUID();
      }
      const view = readPreference('teamboard:view', '');
      if (view === 'board' || view === 'lanes') {
        cache.boardViews[selectedId] = view;
        cache.pending[BOARD_VIEW + selectedId] = crypto.randomUUID();
      }
      writePreference(ownerKey, userId);
    }
  }
  // Tip dismissal: "true" was confirmed by the server, "pending" was not yet saved, and a
  // browser that showed all tips before dismissal was synchronized counts as dismissed. Those
  // versions had three tips.
  const tips = readPreference(tipsDismissedKey(userId), 'unknown');
  if (tips === 'true') cache.tipsDismissed = true;
  else if (
    tips === 'pending' ||
    (tips === 'unknown' && Number(readPreference(tipsProgressKey(userId), '0')) >= 3)
  ) {
    cache.tipsDismissed = true;
    cache.pending.tipsDismissed = crypto.randomUUID();
  }
  cache.downloaded = tips === 'true' || tips === 'false';
  saveCache(userId, cache);
}

export function changePreferences(userId: string, input: PreferenceChanges) {
  const changes = preferenceChangesSchema.parse(input);
  const cache = readCache(userId);
  const keys = [
    ...(Object.keys(changes) as (keyof PreferenceChanges)[]).filter(
      (key) =>
        key !== 'boardViews' &&
        key !== 'shortcuts' &&
        key !== 'formFields' &&
        key !== 'laneOrders' &&
        changes[key] !== undefined,
    ),
    ...Object.keys(changes.laneOrders ?? {}).map((boardId) => LANE_ORDER + boardId),
    ...Object.keys(changes.boardViews ?? {}).map((boardId) => BOARD_VIEW + boardId),
    ...Object.keys(changes.shortcuts ?? {}).map((action) => SHORTCUT + action),
    ...Object.keys(changes.formFields ?? {}).map((field) => FORM_FIELD + field),
  ];
  for (const key of keys) {
    assign(cache, key, valueOf(changes as AccountPreferences, key));
    cache.pending[key] = crypto.randomUUID();
  }
  saveCache(userId, cache);
}

async function synchronize(userId: string, transport: typeof api) {
  do {
    const before = readCache(userId);
    // A pending change to something this version no longer has (such as a removed shortcut) has no
    // value to send. The server would refuse it, and with it every later synchronization.
    for (const key of Object.keys(before.pending))
      if (valueOf(before, key) === undefined) delete before.pending[key];
    saveCache(userId, before);
    const sent = Object.fromEntries(Object.entries(before.pending).slice(0, 500));
    const changes: PreferenceChanges = {};
    for (const key of Object.keys(sent)) assign(changes, key, valueOf(before, key));
    const remote = accountPreferencesSchema.parse(
      await transport<AccountPreferences>('/me/preferences', {
        ...(Object.keys(sent).length ? post(changes) : {}),
        headers: { 'X-Teamboard-User': userId },
      }),
    );
    const latest = readCache(userId);
    for (const [key, token] of Object.entries(sent)) {
      // A slow acknowledgement must not erase a newer choice made while saving.
      if (latest.pending[key] === token) delete latest.pending[key];
    }
    const merged: Cache = { ...remote, pending: latest.pending, downloaded: true };
    for (const key of Object.keys(latest.pending)) assign(merged, key, valueOf(latest, key));
    saveCache(userId, merged);
  } while (Object.keys(readCache(userId).pending).length);
}

/** Uploads pending changes and downloads the account's preferences. Concurrent calls share one run. */
export function synchronizePreferences(userId: string, transport: typeof api = api) {
  const existing = inFlight.get(userId);
  if (existing) return existing;
  const run =
    typeof navigator !== 'undefined' && navigator.locks
      ? navigator.locks.request(`teamboard-preferences:${userId}`, () =>
          synchronize(userId, transport),
        )
      : synchronize(userId, transport);
  const pending = run.finally(() => {
    inFlight.delete(userId);
  });
  inFlight.set(userId, pending);
  return pending;
}

/** Saves pending changes, for example before signing out. */
export async function flushPreferences(userId: string) {
  if (Object.keys(readCache(userId).pending).length) await synchronizePreferences(userId);
}

export function useAccountPreferences(userId: string | undefined, live = false) {
  const [raw] = usePreference(accountPreferencesKey(userId ?? 'signed-out'), '');
  const cache = useMemo(() => decodeCache(raw), [raw]);
  const hasPending = Object.keys(cache.pending).length > 0;
  // The user whose preferences were confirmed in this page session.
  const [checkedUser, setCheckedUser] = useState<string>();
  useEffect(() => {
    // Also offline, so migrated choices apply before the first synchronization.
    if (userId) importLegacyPreferences(userId);
  }, [userId]);
  const run = useCallback(async () => {
    if (!userId || !navigator.onLine) return;
    try {
      await synchronizePreferences(userId);
      setCheckedUser(userId);
    } catch (error) {
      // Unreachable server: preferences downloaded earlier remain trustworthy.
      if (!(error instanceof ApiError) && readCache(userId).downloaded) setCheckedUser(userId);
    }
  }, [userId]);
  useEffect(() => {
    void run();
  }, [run, hasPending]);
  // Pushes announce changes from other devices, so polling slows down while they are live.
  useResume(userId ? run : undefined, live ? 300_000 : 30_000);

  const setSidebarCollapsed = useCallback(
    (collapsed: boolean) => {
      if (userId) changePreferences(userId, { sidebarCollapsed: collapsed });
    },
    [userId],
  );
  const setBoardView = useCallback(
    (boardId: string, view: BoardView) => {
      if (userId) changePreferences(userId, { boardViews: { [boardId]: view } });
    },
    [userId],
  );
  const setLaneOrder = useCallback(
    (boardId: string, memberIds: string[]) => {
      if (userId) changePreferences(userId, { laneOrders: { [boardId]: memberIds } });
    },
    [userId],
  );
  const setFormFields = useCallback(
    (formFields: FormFields) => {
      if (userId) changePreferences(userId, { formFields });
    },
    [userId],
  );
  const setVim = useCallback(
    (changes: { vimMode?: boolean; vimConfig?: string }) => {
      if (userId) changePreferences(userId, changes);
    },
    [userId],
  );
  const setShortcuts = useCallback(
    (shortcuts: Shortcuts) => {
      if (userId) changePreferences(userId, { shortcuts });
    },
    [userId],
  );
  const dismissTips = useCallback(() => {
    if (!userId) return;
    if (!readCache(userId).tipsDismissed) changePreferences(userId, { tipsDismissed: true });
    writePreference(tipsProgressKey(userId), String(TIP_COUNT));
  }, [userId]);
  return {
    sidebarCollapsed: cache.sidebarCollapsed ?? matchMedia('(max-width: 720px)').matches,
    boardViews: cache.boardViews,
    setSidebarCollapsed,
    setBoardView,
    shortcuts: cache.shortcuts,
    setShortcuts,
    laneOrders: cache.laneOrders,
    setLaneOrder,
    vimMode: cache.vimMode,
    vimConfig: cache.vimConfig,
    formFields: cache.formFields,
    setFormFields,
    setVim,
    // On a fresh browser, wait for the account's preferences before showing a tip, so a tip
    // the user already dismissed elsewhere never flashes while the request is in flight.
    refresh: run,
    tipsAllowed:
      Boolean(userId) &&
      !cache.tipsDismissed &&
      (checkedUser === userId || (!navigator.onLine && cache.downloaded)),
    dismissTips,
  };
}
