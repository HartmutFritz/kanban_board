import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { api, ApiError, NetworkError, post } from './api';
import { useResume } from './resume';
import { store, type BoardStore, type PendingOperation } from './store';
import {
  OPERATION_BATCH_LIMIT,
  type BatchResult,
  type BoardRead,
  type BoardUpdate,
  type BoardSnapshot,
  type Receipt,
} from '../shared/domain';

type Transport = typeof api;
export type Lock = (name: string, task: () => Promise<void>) => Promise<void>;

// Retrying these responses can never succeed, so the change is kept for review instead.
const PERMANENT = new Set([400, 403, 404, 409, 410, 413, 422]);
// The board itself is missing or inaccessible, so none of its queued changes can be applied.
const BOARD_UNAVAILABLE = new Set([403, 404, 410]);

function isPermanent(error: unknown): error is ApiError {
  return error instanceof ApiError && PERMANENT.has(error.status);
}

// Batches stay well below the server's 1 MiB request limit, even with long descriptions.
const BATCH_BYTES = 256 * 1024;

/** Splits queued entries into requests of at most OPERATION_BATCH_LIMIT entries and ~BATCH_BYTES. */
function batches(entries: PendingOperation[]) {
  const result: PendingOperation[][] = [];
  let current: PendingOperation[] = [];
  let bytes = 0;
  for (const entry of entries) {
    const size = JSON.stringify(entry.operation).length;
    if (current.length && (current.length >= OPERATION_BATCH_LIMIT || bytes + size > BATCH_BYTES)) {
      result.push(current);
      current = [];
      bytes = 0;
    }
    current.push(entry);
    bytes += size;
  }
  if (current.length) result.push(current);
  return result;
}

export async function synchronizeBoard(
  database: BoardStore,
  userId: string,
  boardId: string,
  transport: Transport = api,
) {
  const headers = { 'X-Teamboard-User': userId };
  try {
    const cached = await database.boards.get([userId, boardId]);
    // Ask only for what changed since the cached revision. After a server restore, the reply is
    // a full board flagged as a reset, which replaces the cache; queued changes are re-projected
    // on top and resolved against the restored board.
    const latest = await transport<BoardUpdate | undefined>(
      `/boards/${boardId}${cached ? `?since=${cached.revision}&changes=1` : ''}`,
      { headers },
    );
    if (latest && !(await database.saveUpdate(userId, latest)))
      await database.saveUpdate(userId, await fullBoard(boardId, headers, transport));
  } catch (error) {
    if (isPermanent(error)) {
      await database.rejectPending(userId, boardId, error.message);
      if (BOARD_UNAVAILABLE.has(error.status)) await database.forgetBoard(userId, boardId);
    }
    throw error;
  }
  // Bound each pass so a busy board cannot starve the other boards.
  const pending = (
    await database.outbox.where('[userId+boardId]').equals([userId, boardId]).sortBy('sequence')
  )
    .filter((entry) => entry.status === 'pending')
    .slice(0, 100);
  for (const batch of batches(pending)) {
    let result: BatchResult;
    try {
      const since = (await database.boards.get([userId, boardId]))?.revision;
      result = await transport(`/boards/${boardId}/operations/batch`, {
        ...post({ operations: batch.map((entry) => entry.operation), since }),
        headers,
      });
    } catch (error) {
      if (!isPermanent(error)) throw error;
      // The server refused the whole batch, for example because one change is invalid, or it
      // does not support batches. Sending each change alone isolates the one it cannot accept.
      for (const entry of batch) await sendOne(database, userId, boardId, entry, transport);
      continue;
    }
    // The board and acknowledgements are committed together, including after a lost
    // response/retry. If the changes do not fit the cache (another tab moved it on), the full
    // board is downloaded and committed with the acknowledgements instead.
    const update = 'changes' in result ? result.changes : result.snapshot;
    if (!(await database.acknowledge(userId, update, result.receipts)))
      await database.acknowledge(
        userId,
        await fullBoard(boardId, headers, transport),
        result.receipts,
      );
  }
}

function fullBoard(boardId: string, headers: Record<string, string>, transport: Transport) {
  return transport<BoardRead>(`/boards/${boardId}`, { headers });
}

async function sendOne(
  database: BoardStore,
  userId: string,
  boardId: string,
  entry: PendingOperation,
  transport: Transport,
) {
  let result: { receipt: Receipt; snapshot: BoardSnapshot };
  try {
    result = await transport(`/boards/${boardId}/operations`, {
      ...post(entry.operation),
      headers: { 'X-Teamboard-User': userId },
    });
  } catch (error) {
    if (!isPermanent(error)) throw error;
    if (BOARD_UNAVAILABLE.has(error.status)) {
      await database.rejectPending(userId, boardId, error.message);
      await database.forgetBoard(userId, boardId);
      throw error;
    }
    // One unacceptable change must not hold back the changes queued after it.
    await database.reject(userId, entry.id, error.message);
    return;
  }
  await database.acknowledge(userId, result.snapshot, [result.receipt]);
}

const webLock: Lock = async (name, task) => {
  if (typeof navigator === 'undefined' || !navigator.locks) return task();
  await navigator.locks.request(name, { ifAvailable: true }, async (lock) => {
    // Another tab holds the lock and is already synchronizing this board.
    if (lock) await task();
  });
};

/**
 * Synchronizes the selected board first, then every board with queued changes. A failure on one
 * board does not stop the others, except for problems that affect every board equally.
 * Returns the first failure, if any.
 */
export async function synchronizeAll(
  database: BoardStore,
  userId: string,
  selectedBoardId: string | undefined,
  transport: Transport = api,
  lock: Lock = webLock,
  /** Further boards to check, for example after a push says the board list changed. */
  alsoCheck: Iterable<string> = [],
): Promise<unknown> {
  const pending = await database.outbox
    .where('userId')
    .equals(userId)
    .filter((entry) => entry.status === 'pending')
    .toArray();
  const boardIds = new Set<string>(selectedBoardId ? [selectedBoardId] : []);
  for (const boardId of alsoCheck) boardIds.add(boardId);
  const withChanges = new Set(pending.map((entry) => entry.boardId));
  for (const boardId of withChanges) boardIds.add(boardId);
  let failure: unknown;
  for (const boardId of boardIds) {
    try {
      await lock(`teamboard-sync:${userId}:${boardId}`, () =>
        synchronizeBoard(database, userId, boardId, transport),
      );
    } catch (error) {
      // A board that was deleted or left is removed from this device. That is only a problem
      // to report when queued changes for it had to be set aside.
      if (
        error instanceof ApiError &&
        BOARD_UNAVAILABLE.has(error.status) &&
        !withChanges.has(boardId)
      )
        continue;
      failure ??= error;
      if (
        error instanceof NetworkError ||
        (error instanceof ApiError && (error.status === 401 || error.status === 429))
      )
        break;
    }
  }
  return failure;
}

export type SyncStatus = 'syncing' | 'synced' | 'offline' | 'error' | 'auth';

export function statusFor(error: unknown): SyncStatus {
  if (error instanceof NetworkError) return 'offline';
  if (error instanceof ApiError && error.status === 401) return 'auth';
  return 'error';
}

/**
 * Synchronizes the selected board and every board with queued changes: on local changes, when
 * the app resumes, and periodically. While push notifications are live (`live`), changes are
 * announced, so polling is only a slow safety net.
 */
export function useSynchronization(
  userId: string | undefined,
  boardId: string | undefined,
  live = false,
) {
  const [status, setStatus] = useState<SyncStatus>(navigator.onLine ? 'synced' : 'offline');
  const [message, setMessage] = useState('');
  const running = useRef(false);
  const rerun = useRef(false);
  const requested = useRef(new Set<string>());
  // A follow-up pass runs in the loop of the pass that was busy, so it reads the account and
  // board from here: after a reload, the board is selected while the first pass is running.
  const target = useRef({ userId, boardId });
  useLayoutEffect(() => {
    target.current = { userId, boardId };
  }, [userId, boardId]);
  const pendingCount = useLiveQuery(
    () =>
      userId
        ? store.outbox
            .where('userId')
            .equals(userId)
            .filter((entry) => entry.status === 'pending')
            .count()
        : Promise.resolve(0),
    [userId],
    0,
  );
  const synchronize = useCallback(async () => {
    if (!userId) return;
    // A change made during a pass is picked up by an immediate follow-up pass.
    if (running.current) {
      rerun.current = true;
      return;
    }
    running.current = true;
    try {
      do {
        rerun.current = false;
        if (!navigator.onLine) {
          setStatus('offline');
          return;
        }
        setStatus('syncing');
        let failure: unknown;
        try {
          const checks = [...requested.current];
          requested.current.clear();
          const { userId: account, boardId: selected } = target.current;
          if (!account) return;
          failure = await synchronizeAll(store, account, selected, api, webLock, checks);
        } catch (error) {
          failure = error ?? new Error('Synchronization failed.');
        }
        setStatus(failure === undefined ? 'synced' : statusFor(failure));
        setMessage(
          failure === undefined
            ? ''
            : failure instanceof Error
              ? failure.message
              : 'Synchronization failed.',
        );
      } while (rerun.current);
    } finally {
      running.current = false;
    }
  }, [userId]);
  // Every local change and every newly opened board starts a pass; resuming and a five-second
  // poll keep the board current.
  useEffect(() => {
    void synchronize();
  }, [synchronize, pendingCount, boardId]);
  useResume(synchronize, live ? 60_000 : 5_000);
  useEffect(() => {
    const offline = () => setStatus('offline');
    window.addEventListener('offline', offline);
    return () => window.removeEventListener('offline', offline);
  }, []);
  /**
   * Checks one board soon, for example after a push about it: a removed board is forgotten, a
   * newly shared one downloaded. The check joins the regular passes; a separate pass could find
   * the board's lock taken by a running one and be skipped for good.
   */
  const checkBoard = useCallback(
    (id: string) => {
      requested.current.add(id);
      void synchronize();
    },
    [synchronize],
  );
  return { status, message, pendingCount, synchronize, checkBoard };
}
