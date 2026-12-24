import type { ServerResponse } from 'node:http';
import { eq, sql } from 'drizzle-orm';
import type pg from 'pg';
import type { Database, Transaction } from './database.js';
import { memberships } from './schema.js';

/**
 * Push notifications for connected browsers (server-sent events).
 *
 * Changes call `notify` inside their transaction. PostgreSQL delivers the notification only after
 * the commit, to every server instance listening on the channel, so pushes never announce
 * uncommitted data and work across several instances. Each instance forwards them to its own
 * connected browsers.
 *
 * Events are hints, never data: they name a board and its new revision, and the browser fetches
 * the changes itself through the normal, authorized API.
 */
const CHANNEL = 'teamboard_events';
const HEARTBEAT = 25_000;
// Re-check the session every few heartbeats, so an expired session's stream closes.
const SESSION_CHECK_EVERY = 12;
const MAX_STREAMS_PER_USER = 10;
// A browser that cannot keep up is disconnected; it reconnects and resynchronizes.
const MAX_BUFFERED_BYTES = 64 * 1024;

export interface BoardNotice {
  boardId?: string;
  /** The board's new revision: its members' devices should synchronize it. */
  revision?: number;
  /** The board list of every current member changed (renamed, roles). */
  list?: boolean;
  /** Accounts whose board list changed although they may no longer be members. */
  users?: string[];
  /** An account whose synchronized preferences changed. */
  preferences?: string;
}

/** Announces a change once the surrounding transaction commits. */
export async function notify(tx: Transaction, notice: BoardNotice) {
  // Payloads are limited to 8000 bytes; very long recipient lists are split.
  const users = notice.users ?? [];
  const chunks: BoardNotice[] = [{ ...notice, users: users.slice(0, 100) }];
  for (let start = 100; start < users.length; start += 100)
    chunks.push({ boardId: notice.boardId, users: users.slice(start, start + 100) });
  for (const chunk of chunks)
    await tx.execute(sql`select pg_notify(${CHANNEL}, ${JSON.stringify(chunk)})`);
}

interface Stream {
  userId: string;
  tokenHash: string;
  response: ServerResponse;
  heartbeats: number;
}

export class EventHub {
  private streams = new Set<Stream>();
  private listener?: pg.PoolClient;
  private closed = false;
  private retry = 1_000;
  private heartbeat?: ReturnType<typeof setInterval>;

  constructor(
    private db: Database,
    private sessionValid: (tokenHash: string) => Promise<boolean>,
    private log: { warn(details: object, message: string): void },
  ) {}

  async start() {
    this.heartbeat = setInterval(() => void this.beat(), HEARTBEAT);
    this.heartbeat.unref();
    await this.listen();
  }

  private async listen() {
    if (this.closed) return;
    let client: pg.PoolClient | undefined;
    try {
      client = await this.db.$client.connect();
      const connected = client;
      client.on('notification', (message) => {
        if (message.channel === CHANNEL && message.payload) void this.dispatch(message.payload);
      });
      client.on('error', (error) => this.lost(connected, error));
      await client.query(`LISTEN ${CHANNEL}`);
      // The server stopped while this was connecting.
      if (this.closed) {
        client.release(true);
        return;
      }
      this.listener = client;
      this.retry = 1_000;
      // Notifications sent while no listener was connected are lost; let every browser catch up.
      this.broadcast('sync', {});
    } catch (error) {
      // Give the connection back, or every retry would take another one from the pool.
      client?.release(true);
      this.log.warn({ err: error }, 'Push notifications unavailable; retrying');
      setTimeout(() => void this.listen(), this.retry).unref();
      this.retry = Math.min(this.retry * 2, 30_000);
    }
  }

  private lost(client: pg.PoolClient, error: Error) {
    if (this.listener !== client) return;
    this.listener = undefined;
    client.release(error);
    this.log.warn({ err: error }, 'Push notification listener disconnected; reconnecting');
    setTimeout(() => void this.listen(), this.retry).unref();
  }

  private async dispatch(payload: string) {
    let notice: BoardNotice;
    try {
      notice = JSON.parse(payload) as BoardNotice;
    } catch {
      return;
    }
    if (notice.preferences) this.send(new Set([notice.preferences]), 'preferences', {});
    if (!notice.boardId) return;
    const members =
      notice.revision !== undefined || notice.list
        ? new Set(
            (
              await this.db
                .select({ userId: memberships.userId })
                .from(memberships)
                .where(eq(memberships.boardId, notice.boardId))
            ).map((row) => row.userId),
          )
        : new Set<string>();
    if (notice.revision !== undefined)
      this.send(members, 'board', { boardId: notice.boardId, revision: notice.revision });
    const listChanged = new Set([...(notice.list ? members : []), ...(notice.users ?? [])]);
    this.send(listChanged, 'boards', { boardId: notice.boardId });
  }

  private write(stream: Stream, text: string) {
    if (stream.response.writableLength > MAX_BUFFERED_BYTES) {
      stream.response.end();
      return;
    }
    stream.response.write(text);
  }

  private send(users: Set<string>, event: string, data: object) {
    if (!users.size) return;
    const text = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const stream of this.streams) if (users.has(stream.userId)) this.write(stream, text);
  }

  private broadcast(event: string, data: object) {
    const text = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const stream of this.streams) this.write(stream, text);
  }

  private async beat() {
    for (const stream of this.streams) {
      stream.heartbeats += 1;
      if (stream.heartbeats % SESSION_CHECK_EVERY === 0) {
        const valid = await this.sessionValid(stream.tokenHash).catch(() => true);
        if (!valid) {
          stream.response.end();
          continue;
        }
      }
      // A comment line keeps proxies from closing an idle connection.
      this.write(stream, ': keep-alive\n\n');
    }
  }

  /** Starts a stream on a hijacked response. Returns false when the account has too many. */
  open(userId: string, tokenHash: string, response: ServerResponse, headers: object) {
    const open = [...this.streams].filter((stream) => stream.userId === userId).length;
    if (open >= MAX_STREAMS_PER_USER) return false;
    response.writeHead(200, {
      ...headers,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      // Ask reverse proxies such as nginx not to buffer the stream.
      'X-Accel-Buffering': 'no',
    });
    // Browsers wait this long before reconnecting after a dropped connection.
    response.write('retry: 5000\n\n');
    const stream: Stream = { userId, tokenHash, response, heartbeats: 0 };
    this.streams.add(stream);
    response.on('close', () => this.streams.delete(stream));
    return true;
  }

  /** Ends the streams of a session, for example when it signs out. */
  endSession(tokenHash: string) {
    for (const stream of this.streams) if (stream.tokenHash === tokenHash) stream.response.end();
  }

  endStreams() {
    for (const stream of this.streams) stream.response.end();
    this.streams.clear();
  }

  async close() {
    this.closed = true;
    clearInterval(this.heartbeat);
    this.endStreams();
    const listener = this.listener;
    this.listener = undefined;
    if (listener) {
      await listener.query(`UNLISTEN ${CHANNEL}`).catch(() => {});
      listener.release();
    }
  }
}
