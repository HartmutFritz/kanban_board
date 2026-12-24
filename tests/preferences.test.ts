import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountPreferences, PreferenceChanges } from '../src/shared/domain';
import { changePreferences, synchronizePreferences } from '../src/client/account-preferences';
import type { api } from '../src/client/api';

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

const empty = (): AccountPreferences => ({
  sidebarCollapsed: null,
  boardViews: {},
  tipsDismissed: false,
  shortcuts: {},
  laneOrders: {},
  vimMode: false,
  vimConfig: '',
  formFields: {},
});
/** A server holding one account's preference document. */
function server(initial = empty()) {
  const state = { document: initial, posts: [] as PreferenceChanges[] };
  const apply = (changes: PreferenceChanges) => {
    state.posts.push(changes);
    state.document = {
      sidebarCollapsed: changes.sidebarCollapsed ?? state.document.sidebarCollapsed,
      boardViews: { ...state.document.boardViews, ...changes.boardViews },
      tipsDismissed: state.document.tipsDismissed || changes.tipsDismissed === true,
      shortcuts: { ...state.document.shortcuts, ...changes.shortcuts },
      laneOrders: { ...state.document.laneOrders, ...changes.laneOrders },
      vimMode: changes.vimMode ?? state.document.vimMode,
      vimConfig: changes.vimConfig ?? state.document.vimConfig,
      formFields: { ...state.document.formFields, ...changes.formFields },
    };
  };
  return { state, apply };
}
const cached = (userId: string) =>
  JSON.parse(localStorage.getItem(`teamboard:account:${userId}`)!) as AccountPreferences & {
    pending: Record<string, string>;
    downloaded: boolean;
  };

describe('synchronized account preferences', () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
    });
    vi.stubGlobal('window', new EventTarget());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('preserves newer choices made while an older save is being acknowledged', async () => {
    const userId = randomUUID();
    const [firstBoard, secondBoard] = [randomUUID(), randomUUID()];
    const remote = server();
    const committed = gate();
    const acknowledged = gate();
    const transport = (async (_path: string, init?: RequestInit) => {
      remote.apply(JSON.parse(String(init?.body)));
      const reply = structuredClone(remote.state.document);
      if (remote.state.posts.length === 1) {
        committed.release();
        await acknowledged.promise;
      }
      return reply;
    }) as typeof api;
    changePreferences(userId, { sidebarCollapsed: true, boardViews: { [firstBoard]: 'lanes' } });
    const saving = synchronizePreferences(userId, transport);
    await committed.promise;
    changePreferences(userId, {
      sidebarCollapsed: false,
      boardViews: { [firstBoard]: 'board', [secondBoard]: 'lanes' },
      tipsDismissed: true,
    });
    acknowledged.release();
    await saving;
    expect(remote.state.posts).toHaveLength(2);
    expect(remote.state.document).toEqual({
      sidebarCollapsed: false,
      boardViews: { [firstBoard]: 'board', [secondBoard]: 'lanes' },
      tipsDismissed: true,
      shortcuts: {},
      laneOrders: {},
      vimMode: false,
      vimConfig: '',
      formFields: {},
    });
    expect(cached(userId)).toMatchObject({
      ...remote.state.document,
      pending: {},
      downloaded: true,
    });
  });

  it('does not overwrite a local choice with a delayed download', async () => {
    const userId = randomUUID();
    const boardId = randomUUID();
    const remote = server({
      ...empty(),
      sidebarCollapsed: false,
      boardViews: { [boardId]: 'board' },
    });
    const downloading = gate();
    const downloaded = gate();
    const transport = (async (_path: string, init?: RequestInit) => {
      if (!init?.body) {
        const reply = structuredClone(remote.state.document);
        downloading.release();
        await downloaded.promise;
        return reply;
      }
      remote.apply(JSON.parse(String(init.body)));
      return structuredClone(remote.state.document);
    }) as typeof api;
    const synchronizing = synchronizePreferences(userId, transport);
    await downloading.promise;
    changePreferences(userId, { sidebarCollapsed: true, boardViews: { [boardId]: 'lanes' } });
    downloaded.release();
    await synchronizing;
    expect(remote.state.document).toEqual({
      sidebarCollapsed: true,
      boardViews: { [boardId]: 'lanes' },
      tipsDismissed: false,
      shortcuts: {},
      laneOrders: {},
      vimMode: false,
      vimConfig: '',
      formFields: {},
    });
  });

  it('migrates the previous layout cache and tip dismissal, including unsaved changes', async () => {
    const userId = randomUUID();
    const [savedBoard, unsavedBoard] = [randomUUID(), randomUUID()];
    localStorage.setItem(
      `teamboard:layout:${userId}`,
      JSON.stringify({
        sidebarCollapsed: true,
        boardViews: { [savedBoard]: 'lanes', [unsavedBoard]: 'lanes' },
        pending: { [unsavedBoard]: randomUUID(), sidebarCollapsed: randomUUID() },
      }),
    );
    localStorage.setItem(`teamboard:tips-dismissed:${userId}`, 'pending');
    const remote = server({ ...empty(), boardViews: { [savedBoard]: 'lanes' } });
    const transport = (async (_path: string, init?: RequestInit) => {
      if (init?.body) remote.apply(JSON.parse(String(init.body)));
      return structuredClone(remote.state.document);
    }) as typeof api;
    await synchronizePreferences(userId, transport);
    expect(remote.state.posts).toEqual([
      { sidebarCollapsed: true, boardViews: { [unsavedBoard]: 'lanes' }, tipsDismissed: true },
    ]);
    expect(remote.state.document).toEqual({
      sidebarCollapsed: true,
      boardViews: { [savedBoard]: 'lanes', [unsavedBoard]: 'lanes' },
      tipsDismissed: true,
      shortcuts: {},
      laneOrders: {},
      vimMode: false,
      vimConfig: '',
      formFields: {},
    });
  });

  it('migrates the oldest device-wide layout once, without leaking it to another account', async () => {
    const userId = randomUUID();
    const boardId = randomUUID();
    localStorage.setItem(`teamboard:selected:${userId}`, boardId);
    localStorage.setItem('teamboard:sidebar-collapsed', 'true');
    localStorage.setItem('teamboard:view', 'lanes');
    // A browser that showed every tip before dismissal was synchronized counts as dismissed.
    localStorage.setItem(`teamboard:tips-seen:${userId}`, '3');
    const remote = server();
    const transport = (async (_path: string, init?: RequestInit) => {
      if (init?.body) remote.apply(JSON.parse(String(init.body)));
      return structuredClone(remote.state.document);
    }) as typeof api;
    await synchronizePreferences(userId, transport);
    expect(remote.state.posts).toEqual([
      { sidebarCollapsed: true, boardViews: { [boardId]: 'lanes' }, tipsDismissed: true },
    ]);
    const otherUser = randomUUID();
    localStorage.setItem(`teamboard:selected:${otherUser}`, randomUUID());
    const otherRemote = server();
    await synchronizePreferences(otherUser, (async (_path: string, init?: RequestInit) => {
      if (init?.body) otherRemote.apply(JSON.parse(String(init.body)));
      return structuredClone(otherRemote.state.document);
    }) as typeof api);
    expect(otherRemote.state.posts).toEqual([]);
    expect(cached(otherUser)).toMatchObject({ tipsDismissed: false, downloaded: true });
  });

  it('merges shortcut choices per action and reads caches from before shortcuts', async () => {
    const userId = randomUUID();
    // A cache written by a version without shortcuts still loads, with the defaults.
    localStorage.setItem(
      `teamboard:account:${userId}`,
      JSON.stringify({
        sidebarCollapsed: true,
        boardViews: {},
        tipsDismissed: false,
        pending: { sidebarCollapsed: 'token' },
        downloaded: true,
      }),
    );
    const remote = server({ ...empty(), shortcuts: { search: 'f' } });
    const transport = (async (_path: string, init?: RequestInit) => {
      if (init?.body) remote.apply(JSON.parse(String(init.body)));
      return structuredClone(remote.state.document);
    }) as typeof api;
    changePreferences(userId, { shortcuts: { add: 'n' } });
    changePreferences(userId, { shortcuts: { advance: null } });
    expect(cached(userId).pending).toHaveProperty('sidebarCollapsed', 'token');
    await synchronizePreferences(userId, transport);
    expect(remote.state.posts).toEqual([
      { sidebarCollapsed: true, shortcuts: { add: 'n', advance: null } },
    ]);
    // Another device's choice for a different action survives.
    expect(cached(userId)).toMatchObject({
      shortcuts: { search: 'f', add: 'n', advance: null },
      pending: {},
    });
  });

  it('keeps each board’s lane order separately, offline until synchronized', async () => {
    const userId = randomUUID();
    const [first, second] = [randomUUID(), randomUUID()];
    const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
    const remote = server({ ...empty(), laneOrders: { [first]: [a!, b!] } });
    const transport = (async (_path: string, init?: RequestInit) => {
      if (init?.body) remote.apply(JSON.parse(String(init.body)));
      return structuredClone(remote.state.document);
    }) as typeof api;
    changePreferences(userId, { laneOrders: { [second]: [c!, a!] } });
    expect(cached(userId).laneOrders).toEqual({ [second]: [c, a] });
    await synchronizePreferences(userId, transport);
    expect(remote.state.posts).toEqual([{ laneOrders: { [second]: [c, a] } }]);
    expect(cached(userId).laneOrders).toEqual({ [first]: [a, b], [second]: [c, a] });
  });

  it('keeps a confirmed tip dismissal and never sends tips back on', async () => {
    const userId = randomUUID();
    const remote = server({ ...empty(), tipsDismissed: true });
    const transport = (async (_path: string, init?: RequestInit) => {
      if (init?.body) remote.apply(JSON.parse(String(init.body)));
      return structuredClone(remote.state.document);
    }) as typeof api;
    await synchronizePreferences(userId, transport);
    expect(cached(userId).tipsDismissed).toBe(true);
    expect(() =>
      changePreferences(userId, { tipsDismissed: false } as unknown as PreferenceChanges),
    ).toThrow();
    expect(remote.state.posts).toEqual([]);
  });
});
