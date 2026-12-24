import { lt, sql } from 'drizzle-orm';
import type { Database } from './database.js';
import { invitations, operations, passwordResets, sessions, taskTombstones } from './schema.js';

const DAY = 24 * 60 * 60 * 1000;

export async function cleanExpiredSessions(db: Database, now = new Date()) {
  const result = await db.delete(sessions).where(lt(sessions.expiresAt, now));
  return result.rowCount ?? 0;
}

/**
 * Deletes operation receipts older than `retentionDays` (0 keeps them forever).
 *
 * Receipts let a client retry a change whose response was lost without applying it twice. Only a
 * client that lost a response and then stayed offline for the whole retention period can replay a
 * change without its receipt. The change is then evaluated again: an edit it already made comes
 * back as a conflict, a repeated creation or deletion as a rejection, and all of them are kept
 * for review. The exception is a creation whose task was deleted in the meantime, which recreates
 * the task.
 */
export async function pruneOperationReceipts(
  db: Database,
  retentionDays: number,
  now = new Date(),
) {
  if (retentionDays <= 0) return 0;
  const cutoff = new Date(now.getTime() - retentionDays * DAY);
  const result = await db.delete(operations).where(lt(operations.createdAt, cutoff));
  return result.rowCount ?? 0;
}

/**
 * Deletes records of deleted tasks older than `retentionDays` (0 keeps them forever). Change sets
 * need them to tell clients which tasks to remove, so each affected board's `history_from` is
 * raised past them: a client whose revision is older then receives the full board instead.
 */
export async function pruneTaskTombstones(db: Database, retentionDays: number, now = new Date()) {
  if (retentionDays <= 0) return 0;
  const cutoff = new Date(now.getTime() - retentionDays * DAY);
  const result = await db.execute<{ count: number }>(sql`
    with pruned as (
      delete from ${taskTombstones} where ${taskTombstones.deletedAt} < ${cutoff}
      returning board_id, revision
    ), raised as (
      update boards set history_from = greatest(boards.history_from, latest.revision)
      from (select board_id, max(revision) as revision from pruned group by board_id) latest
      where boards.id = latest.board_id
    )
    select count(*)::int as count from pruned`);
  return result.rows[0]?.count ?? 0;
}

/** Deletes invitations 30 days after they expired; used ones expire on the same schedule. */
export async function pruneInvitations(db: Database, now = new Date()) {
  const cutoff = new Date(now.getTime() - 30 * DAY);
  const result = await db.delete(invitations).where(lt(invitations.expiresAt, cutoff));
  // Password-reset links follow the same schedule.
  const resets = await db.delete(passwordResets).where(lt(passwordResets.expiresAt, cutoff));
  return (result.rowCount ?? 0) + (resets.rowCount ?? 0);
}

export interface MaintenanceOptions {
  receiptRetentionDays: number;
  log: {
    info(details: object, message: string): void;
    error(details: object, message: string): void;
  };
  intervalMs?: number;
}

/**
 * Runs cleanup now and then hourly. Returns a function that stops the schedule and waits for a
 * run in progress.
 */
export function scheduleMaintenance(db: Database, options: MaintenanceOptions) {
  const run = async () => {
    try {
      const expiredSessions = await cleanExpiredSessions(db);
      const prunedReceipts = await pruneOperationReceipts(db, options.receiptRetentionDays);
      const prunedTombstones = await pruneTaskTombstones(db, options.receiptRetentionDays);
      const prunedInvitations = await pruneInvitations(db);
      if (expiredSessions || prunedReceipts || prunedTombstones || prunedInvitations)
        options.log.info(
          { expiredSessions, prunedReceipts, prunedTombstones, prunedInvitations },
          'Database maintenance completed',
        );
    } catch (error) {
      // A failed cleanup is retried on the next run; it must never stop the server.
      options.log.error({ err: error }, 'Database maintenance failed');
    }
  };
  let latest = run();
  const timer = setInterval(
    () => {
      latest = latest.then(run);
    },
    options.intervalMs ?? 60 * 60 * 1000,
  );
  timer.unref();
  return async () => {
    clearInterval(timer);
    await latest;
  };
}
