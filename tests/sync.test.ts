import 'fake-indexeddb/auto';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  evaluateOperation,
  expectedFor,
  operationSchema,
  projectOperation,
  type BoardChanges,
  type BoardSnapshot,
  type Operation,
  type Receipt,
} from '../src/shared/domain';
import { BoardStore } from '../src/client/store';
import { statusFor, synchronizeAll, synchronizeBoard, type Lock } from '../src/client/sync';
import { ApiError, NetworkError, type api } from '../src/client/api';
import { createTask, emptyBoard, userId } from './fixtures';

describe('durable offline synchronization', () => {
  let database: BoardStore;
  let remote: BoardSnapshot;
  let receipts: Map<string, Receipt>;
  let loseNextResponse: boolean;
  let supportsBatches: boolean;
  let requests: string[];
  const transport = (async (path: string, init?: RequestInit) => {
    requests.push(path);
    if (!init?.body) {
      // Like the server: a client revision above the server's means the server was restored.
      const since = Number(new URL(path, 'http://test').searchParams.get('since') ?? -1);
      return structuredClone(since > remote.revision ? { ...remote, reset: true } : remote);
    }
    const batch = path.endsWith('/operations/batch');
    // Servers before batching have no such route.
    if (batch && !supportsBatches) throw new ApiError(404, 'Not found.');
    const body = JSON.parse(String(init.body)) as { operations?: unknown[] };
    const operations = (batch ? body.operations! : [body]).map((item) =>
      operationSchema.parse(item),
    );
    const results = operations.map((operation) => {
      let receipt = receipts.get(operation.id);
      if (!receipt) {
        receipt = evaluateOperation(remote, operation);
        if (receipt.status === 'applied')
          remote = { ...projectOperation(remote, operation), revision: remote.revision + 1 };
        receipts.set(operation.id, receipt);
      }
      return receipt;
    });
    if (loseNextResponse) {
      loseNextResponse = false;
      throw new TypeError('Connection lost after server commit');
    }
    return structuredClone(
      batch ? { receipts: results, snapshot: remote } : { receipt: results[0], snapshot: remote },
    );
  }) as typeof api;

  beforeEach(async () => {
    database = new BoardStore(`test-${randomUUID()}`);
    remote = emptyBoard();
    receipts = new Map();
    loseNextResponse = false;
    supportsBatches = true;
    requests = [];
    await database.saveSnapshot(userId, remote);
  });
  afterEach(async () => {
    await database.delete();
  });

  it('persists and synchronizes dependent offline edits without self-conflicts', async () => {
    const creation = createTask(remote);
    await database.enqueue(userId, remote.id, creation, 'Create');
    for (const title of ['Draft release plan', 'Final release plan']) {
      const local = (await database.view(userId, remote.id)).board!;
      const task = local.tasks[0]!;
      await database.enqueue(
        userId,
        remote.id,
        {
          id: randomUUID(),
          type: 'update',
          taskId: task.id,
          changes: { title },
          expected: expectedFor(task, { title }),
        },
        title,
      );
    }
    database.close();
    await database.open();
    expect((await database.view(userId, remote.id)).board?.tasks[0]?.title).toBe(
      'Final release plan',
    );
    await synchronizeBoard(database, userId, remote.id, transport);
    expect(remote.tasks[0]?.title).toBe('Final release plan');
    expect(remote.revision).toBe(3);
    expect(await database.outbox.count()).toBe(0);
  });

  it('retries a lost acknowledgement exactly once on the server', async () => {
    await database.enqueue(userId, remote.id, createTask(remote), 'Create');
    loseNextResponse = true;
    await expect(synchronizeBoard(database, userId, remote.id, transport)).rejects.toThrow(
      'Connection lost',
    );
    expect(remote.tasks).toHaveLength(1);
    expect(await database.outbox.count()).toBe(1);
    await synchronizeBoard(database, userId, remote.id, transport);
    expect(remote.tasks).toHaveLength(1);
    expect(remote.revision).toBe(1);
    expect(await database.outbox.count()).toBe(0);
    expect((await database.view(userId, remote.id)).board?.tasks).toHaveLength(1);
  });

  it('merges unrelated changes and preserves competing edits for review', async () => {
    remote = projectOperation(remote, createTask(remote));
    await database.saveSnapshot(userId, remote);
    const base = remote.tasks[0]!;
    const update = (changes: { title?: string; description?: string }): Operation => ({
      id: randomUUID(),
      type: 'update',
      taskId: base.id,
      changes,
      expected: expectedFor(base, changes),
    });
    await database.enqueue(userId, remote.id, update({ description: 'Offline notes' }), 'Notes');
    await database.enqueue(userId, remote.id, update({ title: 'My offline title' }), 'Title');
    remote = { ...projectOperation(remote, update({ title: 'A teammate’s title' })), revision: 1 };
    await synchronizeBoard(database, userId, remote.id, transport);
    expect(remote.tasks[0]).toMatchObject({
      title: 'A teammate’s title',
      description: 'Offline notes',
    });
    const view = await database.view(userId, remote.id);
    expect(view.board?.tasks[0]?.title).toBe('A teammate’s title');
    expect(view.operations).toHaveLength(1);
    expect(view.operations[0]).toMatchObject({
      status: 'conflict',
      operation: { changes: { title: 'My offline title' } },
    });
  });

  it('does not resurrect a task deleted while a client was offline', async () => {
    remote = projectOperation(remote, createTask(remote));
    await database.saveSnapshot(userId, remote);
    const task = remote.tasks[0]!;
    await database.enqueue(
      userId,
      remote.id,
      {
        id: randomUUID(),
        type: 'update',
        taskId: task.id,
        changes: { title: 'Offline edit' },
        expected: expectedFor(task, { title: 'Offline edit' }),
      },
      'Edit',
    );
    remote = { ...remote, tasks: [], revision: 1 };
    await synchronizeBoard(database, userId, remote.id, transport);
    expect((await database.view(userId, remote.id)).board?.tasks).toEqual([]);
    expect((await database.outbox.toArray())[0]?.status).toBe('rejected');
  });

  it('sends queued changes in batches and settles every receipt', async () => {
    const creations = [createTask(remote, 'One'), createTask(remote, 'Two'), createTask(remote)];
    for (const creation of creations) await database.enqueue(userId, remote.id, creation, 'Add');
    await synchronizeBoard(database, userId, remote.id, transport);
    expect(requests.map((path) => path.split('?')[0])).toEqual([
      `/boards/${remote.id}`,
      `/boards/${remote.id}/operations/batch`,
    ]);
    expect(remote.tasks).toHaveLength(3);
    expect(await database.outbox.count()).toBe(0);
    expect((await database.boards.get([userId, remote.id]))?.revision).toBe(3);
  });

  it('splits large queues so each request stays small', async () => {
    for (let index = 0; index < 30; index++) {
      const creation = createTask(remote, `Long ${index}`);
      creation.task.description = 'x'.repeat(10_000);
      await database.enqueue(userId, remote.id, creation, 'Add');
    }
    await synchronizeBoard(database, userId, remote.id, transport);
    const sent = requests.filter((path) => path.endsWith('/batch'));
    expect(sent.length).toBe(2);
    expect(remote.tasks).toHaveLength(30);
    expect(await database.outbox.count()).toBe(0);
  });

  it('falls back to single operations when the server has no batch endpoint', async () => {
    supportsBatches = false;
    await database.enqueue(userId, remote.id, createTask(remote, 'One'), 'Add');
    await database.enqueue(userId, remote.id, createTask(remote, 'Two'), 'Add');
    await synchronizeBoard(database, userId, remote.id, transport);
    expect(requests.filter((path) => path.endsWith('/operations'))).toHaveLength(2);
    expect(remote.tasks).toHaveLength(2);
    // A missing route is not a missing board: nothing is set aside for review.
    expect(await database.outbox.count()).toBe(0);
  });

  it('replaces the cache when the server was restored to an older revision', async () => {
    // This device last saw revision 7, including a task the restored server never had.
    const stale = projectOperation(remote, createTask(remote, 'Lost in the restore'));
    await database.saveSnapshot(userId, { ...stale, revision: 7 });
    remote = { ...projectOperation(remote, createTask(remote, 'From the backup')), revision: 2 };
    const queued = createTask(remote, 'Queued offline');
    await database.enqueue(userId, remote.id, queued, 'Add');
    await synchronizeBoard(database, userId, remote.id, transport);
    const view = await database.view(userId, remote.id);
    expect(view.board?.tasks.map((task) => task.title).sort()).toEqual([
      'From the backup',
      'Queued offline',
    ]);
    expect(view.board?.revision).toBe(3);
    // Without the reset, an older snapshot never replaces a newer cached one.
    await database.saveSnapshot(userId, { ...stale, revision: 1 });
    expect((await database.boards.get([userId, remote.id]))?.revision).toBe(3);
  });

  it('isolates cached snapshots and pending operations by account', async () => {
    const other = randomUUID();
    await database.saveSnapshot(other, { ...remote, name: 'Other account snapshot' });
    await database.enqueue(other, remote.id, createTask(remote), 'Other account task');
    expect((await database.view(userId, remote.id)).board?.tasks).toHaveLength(0);
    expect((await database.view(other, remote.id)).board?.tasks).toHaveLength(1);
    await synchronizeBoard(database, userId, remote.id, transport);
    expect(await database.outbox.count()).toBe(1);
  });
});

describe('synchronization failure isolation', () => {
  let database: BoardStore;
  let boards: Map<string, BoardSnapshot>;
  let requests: string[];
  // Simulates a server holding several boards. `refuse` returns an error for a request, if any.
  let refuse: (path: string, operation?: Operation) => Error | undefined;
  const noLock: Lock = (_name, task) => task();
  const transport = (async (path: string, init?: RequestInit) => {
    requests.push(path);
    const body = init?.body ? (JSON.parse(String(init.body)) as { operations?: unknown[] }) : {};
    const batch = path.endsWith('/operations/batch');
    const operations = !init?.body
      ? []
      : (batch ? body.operations! : [body]).map((item) => operationSchema.parse(item));
    // A batch is refused as a whole when the server would refuse any of its operations.
    const refusal = operations.length
      ? operations.map((operation) => refuse(path, operation)).find(Boolean)
      : refuse(path);
    if (refusal) throw refusal;
    const id = path.split('/')[2]!.split('?')[0]!;
    if (!operations.length) return structuredClone(boards.get(id)!);
    const results = operations.map((operation) => {
      const board = boards.get(id)!;
      const receipt = evaluateOperation(board, operation);
      if (receipt.status === 'applied')
        boards.set(id, { ...projectOperation(board, operation), revision: board.revision + 1 });
      return receipt;
    });
    const snapshot = structuredClone(boards.get(id)!);
    return batch ? { receipts: results, snapshot } : { receipt: results[0], snapshot };
  }) as typeof api;

  async function download() {
    const board = emptyBoard();
    boards.set(board.id, board);
    await database.saveSnapshot(userId, board);
    return board;
  }
  const statuses = async () =>
    Object.fromEntries(
      (await database.outbox.toArray()).map((entry) => [entry.id, entry.status] as const),
    );

  beforeEach(() => {
    database = new BoardStore(`test-${randomUUID()}`);
    boards = new Map();
    requests = [];
    refuse = () => undefined;
  });
  afterEach(async () => {
    await database.delete();
  });

  it('keeps later changes flowing when the server permanently refuses one', async () => {
    const board = await download();
    const refused = createTask(board, 'Refused');
    const accepted = createTask(board, 'Accepted');
    await database.enqueue(userId, board.id, refused, 'Refused');
    await database.enqueue(userId, board.id, accepted, 'Accepted');
    refuse = (_path, operation) =>
      operation?.id === refused.id ? new ApiError(400, 'Invalid task ordering key.') : undefined;
    await synchronizeBoard(database, userId, board.id, transport);
    expect(boards.get(board.id)!.tasks.map((task) => task.title)).toEqual(['Accepted']);
    const [entry] = await database.outbox.toArray();
    expect(entry).toMatchObject({
      id: refused.id,
      status: 'rejected',
      message: 'Invalid task ordering key.',
    });
  });

  it('synchronizes the open board first when another board has become inaccessible', async () => {
    const lost = await download();
    const open = await download();
    const lostChange = createTask(lost, 'Lost');
    const openChange = createTask(open, 'Open');
    await database.enqueue(userId, lost.id, lostChange, 'Lost');
    await database.enqueue(userId, open.id, openChange, 'Open');
    refuse = (path) =>
      path.startsWith(`/boards/${lost.id}`)
        ? new ApiError(404, 'Board not found or access has been removed.')
        : undefined;
    const failure = await synchronizeAll(database, userId, open.id, transport, noLock);
    expect(failure).toBeInstanceOf(ApiError);
    expect(statusFor(failure)).toBe('error');
    expect(requests[0]).toMatch(`/boards/${open.id}`);
    expect(boards.get(open.id)!.tasks).toHaveLength(1);
    expect(await statuses()).toEqual({ [lostChange.id]: 'rejected' });
    // The board itself is removed from the device; the change stays for reference.
    expect(await database.boards.get([userId, lost.id])).toBeUndefined();
    expect(await database.boards.get([userId, open.id])).toBeDefined();
    // The inaccessible board's changes are kept for review and no longer retried.
    requests = [];
    expect(await synchronizeAll(database, userId, open.id, transport, noLock)).toBeUndefined();
    expect(requests.every((path) => path.startsWith(`/boards/${open.id}`))).toBe(true);
  });

  it('forgets a checked board the account lost, without reporting a sync problem', async () => {
    const open = await download();
    const lost = await download();
    refuse = (path) =>
      path.startsWith(`/boards/${lost.id}`)
        ? new ApiError(404, 'Board not found or access has been removed.')
        : undefined;
    // A push said the board list changed; checking the board shows it is gone.
    expect(
      await synchronizeAll(database, userId, open.id, transport, noLock, [lost.id]),
    ).toBeUndefined();
    expect(await database.boards.get([userId, lost.id])).toBeUndefined();
    expect(await database.boards.get([userId, open.id])).toBeDefined();
    // With queued changes, losing the board is still reported: those changes were set aside.
    const again = await download();
    await database.enqueue(userId, again.id, createTask(again), 'Queued');
    refuse = (path) =>
      path.startsWith(`/boards/${again.id}`)
        ? new ApiError(404, 'Board not found or access has been removed.')
        : undefined;
    expect(
      await synchronizeAll(database, userId, open.id, transport, noLock, [again.id]),
    ).toBeInstanceOf(ApiError);
  });

  it('rejects every queued change of a board the server no longer lets this account edit', async () => {
    const board = await download();
    const first = createTask(board, 'First');
    const second = createTask(board, 'Second');
    await database.enqueue(userId, board.id, first, 'First');
    await database.enqueue(userId, board.id, second, 'Second');
    refuse = (_path, operation) =>
      operation ? new ApiError(403, 'Access to this board has been removed.') : undefined;
    await expect(synchronizeBoard(database, userId, board.id, transport)).rejects.toThrow(
      'Access to this board has been removed.',
    );
    expect(await statuses()).toEqual({ [first.id]: 'rejected', [second.id]: 'rejected' });
    expect(await database.boards.get([userId, board.id])).toBeUndefined();
    // Deleting or leaving a board on purpose also discards its queued changes.
    await database.forgetBoard(userId, board.id, true);
    expect(await database.outbox.count()).toBe(0);
  });

  it('keeps changes queued and stops early when the connection or session fails', async () => {
    for (const [error, status] of [
      [new NetworkError('The server could not be reached.'), 'offline'],
      [new ApiError(401, 'Sign in to synchronize your boards.'), 'auth'],
      [new ApiError(503, 'The server could not complete the request.'), 'error'],
    ] as const) {
      await database.outbox.clear();
      const first = await download();
      const second = await download();
      await database.enqueue(userId, first.id, createTask(first), 'First');
      await database.enqueue(userId, second.id, createTask(second), 'Second');
      requests = [];
      refuse = () => error;
      const failure = await synchronizeAll(database, userId, undefined, transport, noLock);
      expect(failure).toBe(error);
      expect(statusFor(failure)).toBe(status);
      expect(Object.values(await statuses())).toEqual(['pending', 'pending']);
      // Server errors are retried on other boards; connection and session failures are not.
      expect(requests).toHaveLength(status === 'error' ? 2 : 1);
    }
  });
});

describe('change-set synchronization', () => {
  let database: BoardStore;
  let history: BoardSnapshot[];
  let requests: string[];
  // Simulates a server that answers with change sets computed from its revision history.
  let staleChanges: boolean;
  const remote = () => history.at(-1)!;
  function changesSince(since: number): BoardChanges {
    const base = history.find((board) => board.revision === since)!;
    const current = remote();
    const before = new Map(base.tasks.map((task) => [task.id, JSON.stringify(task)]));
    return {
      kind: 'changes',
      id: current.id,
      // A stale reply claims a base revision this client does not have.
      since: staleChanges ? since - 1 : since,
      revision: current.revision,
      name: current.name,
      columns: current.columns,
      members: current.members,
      labels: current.labels,
      tasks: current.tasks.filter((task) => before.get(task.id) !== JSON.stringify(task)),
      deletedTaskIds: base.tasks
        .filter((task) => !current.tasks.some((item) => item.id === task.id))
        .map((task) => task.id),
    };
  }
  const transport = (async (path: string, init?: RequestInit) => {
    requests.push(path);
    if (!init?.body) {
      const query = new URL(path, 'http://test').searchParams;
      const since = query.get('since');
      if (since === null || query.get('changes') !== '1') return structuredClone(remote());
      if (Number(since) === remote().revision) return undefined;
      return structuredClone(changesSince(Number(since)));
    }
    const body = JSON.parse(String(init.body)) as { operations: Operation[]; since: number };
    const receipts = body.operations.map((operation) => {
      const receipt = evaluateOperation(remote(), operation);
      if (receipt.status === 'applied')
        history.push({ ...projectOperation(remote(), operation), revision: remote().revision + 1 });
      return receipt;
    });
    return structuredClone({ receipts, changes: changesSince(body.since) });
  }) as typeof api;
  const cached = async () => {
    const { userId: _, ...board } = (await database.boards.get([userId, remote().id]))!;
    return { ...board, tasks: [...board.tasks].sort((a, b) => a.id.localeCompare(b.id)) };
  };
  const expected = () => ({
    ...remote(),
    tasks: [...remote().tasks].sort((a, b) => a.id.localeCompare(b.id)),
  });

  beforeEach(async () => {
    database = new BoardStore(`test-${randomUUID()}`);
    let board = emptyBoard();
    history = [board];
    for (const title of ['Kept', 'Edited', 'Removed']) {
      board = {
        ...projectOperation(board, createTask(board, title)),
        revision: board.revision + 1,
      };
      history.push(board);
    }
    await database.saveSnapshot(userId, board);
    requests = [];
    staleChanges = false;
  });
  afterEach(async () => {
    await database.delete();
  });

  function teammateEdits() {
    const board = remote();
    const edited = board.tasks.find((task) => task.title === 'Edited')!;
    const removed = board.tasks.find((task) => task.title === 'Removed')!;
    let next = projectOperation(board, {
      id: randomUUID(),
      type: 'update',
      taskId: edited.id,
      changes: { title: 'Edited by a teammate' },
      expected: expectedFor(edited, { title: 'Edited by a teammate' }),
    });
    next = projectOperation(next, {
      id: randomUUID(),
      type: 'delete',
      taskId: removed.id,
      expectedVersion: removed.version,
    });
    history.push({ ...next, revision: board.revision + 1 });
  }

  it('downloads and applies only the changes since the cached revision', async () => {
    teammateEdits();
    await synchronizeBoard(database, userId, remote().id, transport);
    expect(requests).toEqual([`/boards/${remote().id}?since=3&changes=1`]);
    expect(await cached()).toEqual(expected());
  });

  it('applies the change set returned for queued changes', async () => {
    teammateEdits();
    await database.enqueue(userId, remote().id, createTask(remote(), 'Mine'), 'Add');
    await synchronizeBoard(database, userId, remote().id, transport);
    expect(await database.outbox.count()).toBe(0);
    expect((await cached()).tasks.map((task) => task.title).sort()).toEqual([
      'Edited by a teammate',
      'Kept',
      'Mine',
    ]);
    expect(await cached()).toEqual(expected());
  });

  it('downloads the full board when a change set does not fit the cache', async () => {
    teammateEdits();
    staleChanges = true;
    await database.enqueue(userId, remote().id, createTask(remote(), 'Mine'), 'Add');
    await synchronizeBoard(database, userId, remote().id, transport);
    // Both the read and the batch reply were refused and replaced by a full download.
    expect(requests.filter((path) => path === `/boards/${remote().id}`)).toHaveLength(2);
    expect(await database.outbox.count()).toBe(0);
    expect(await cached()).toEqual(expected());
  });
});
