import { randomBytes, randomUUID, scryptSync } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/server/app';
import { connectDatabase } from '../src/server/database';
import {
  applyChanges,
  expectedFor,
  OPERATION_BATCH_LIMIT,
  type Account,
  type AccountPreferences,
  type AdminUser,
  type BoardChanges,
  type BoardRead,
  type BoardSnapshot,
  type BoardSummary,
  type CreatedInvitation,
  type InvitationPreview,
  type InvitationSummary,
  type Operation,
  type PasswordResetLink,
  type Receipt,
  type User,
} from '../src/shared/domain';
import { invitations, operations, sessions, users } from '../src/server/schema';
import {
  cleanExpiredSessions,
  pruneOperationReceipts,
  pruneInvitations,
  pruneTaskTombstones,
} from '../src/server/maintenance';
import { grantAdministrators, needsRehash } from '../src/server/auth';
import { createTask } from './fixtures';

describe.skipIf(!process.env.TEST_DATABASE_URL)('PostgreSQL API integration', () => {
  let app: FastifyInstance;
  let connection: ReturnType<typeof connectDatabase>;
  const accounts: { user: User; cookie: string }[] = [];
  const password = 'a-long-test-password';
  beforeAll(async () => {
    connection = connectDatabase(process.env.TEST_DATABASE_URL!);
    await migrate(connection.db, { migrationsFolder: './drizzle' });
    app = await buildApp({ db: connection.db });
    for (const name of ['Alice', 'Bob', 'Casey']) {
      const result = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { name, email: `${randomUUID()}@example.com`, password },
      });
      expect(result.statusCode).toBe(201);
      const setCookie = String(result.headers['set-cookie']);
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('SameSite=Lax');
      accounts.push({ user: result.json<User>(), cookie: setCookie.split(';')[0]! });
    }
  });
  afterAll(async () => {
    await app?.close();
    await connection?.pool.end();
  });

  async function newBoard(account = 0) {
    const result = await app.inject({
      method: 'POST',
      url: '/api/boards',
      headers: { cookie: accounts[account]!.cookie },
      payload: { name: 'Test board' },
    });
    expect(result.statusCode).toBe(201);
    return result.json<BoardSnapshot>();
  }
  async function send(board: BoardSnapshot, operation: Operation, account = 0) {
    return app.inject({
      method: 'POST',
      url: `/api/boards/${board.id}/operations`,
      headers: { cookie: accounts[account]!.cookie },
      payload: operation,
    });
  }
  type Result = { receipt: Receipt; snapshot: BoardSnapshot };
  // A batch sent without `since` is answered with the full board.
  type FullBatch = { receipts: Receipt[]; snapshot: BoardSnapshot };

  it('stops cleanly when closing also ends the database pool, as the server does', async () => {
    const own = connectDatabase(process.env.TEST_DATABASE_URL!);
    const stopping = await buildApp({ db: own.db });
    stopping.addHook('onClose', () => own.pool.end());
    await stopping.close();
    expect(own.pool.ended).toBe(true);
  });
  it('enforces authentication, origin checks, and account identity', async () => {
    expect((await app.inject('/api/boards')).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/boards',
          headers: { cookie: accounts[0]!.cookie, origin: 'https://unrelated.example' },
          payload: { name: 'CSRF' },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/boards',
          headers: { cookie: accounts[0]!.cookie, 'x-teamboard-user': accounts[1]!.user.id },
        })
      ).statusCode,
    ).toBe(401);
    const wrong = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: accounts[0]!.user.email, password: 'incorrect-password' },
    });
    expect(wrong.statusCode).toBe(401);
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: accounts[0]!.user.email.toUpperCase(), password },
    });
    expect(login.statusCode).toBe(200);
    expect(login.json()).not.toHaveProperty('passwordHash');
    expect((await app.inject('/api/health')).headers['cache-control']).toBe('no-store');
  });

  it('supports HTTPS termination with secure cookies and bounded forwarded-client trust', async () => {
    const origin = 'https://homelab.example-tailnet.ts.net';
    const proxied = await buildApp({
      db: connection.db,
      publicOrigin: `${origin}/`,
      trustProxyHops: 1,
    });
    try {
      const email = `${randomUUID()}@example.com`;
      const headers = {
        origin,
        'x-forwarded-proto': 'https',
        'x-forwarded-for': '192.0.2.1, 100.80.0.7',
      };
      const registered = await proxied.inject({
        method: 'POST',
        url: '/api/auth/register',
        headers,
        payload: { name: 'Remote user', email, password },
      });
      expect(registered.statusCode).toBe(201);
      expect(registered.headers['set-cookie']).toContain('Secure');
      expect(registered.headers['set-cookie']).toContain('HttpOnly');
      const cookie = String(registered.headers['set-cookie']).split(';')[0]!;
      expect(
        (await proxied.inject({ url: '/api/boards', headers: { cookie, ...headers } })).statusCode,
      ).toBe(200);
      expect(
        (
          await proxied.inject({
            method: 'POST',
            url: '/api/boards',
            headers: { cookie, ...headers, origin: 'https://unrelated.example' },
            payload: { name: 'Blocked' },
          })
        ).statusCode,
      ).toBe(403);
      // Varying an untrusted address before the last proxy hop cannot bypass the limit.
      for (let attempt = 0; attempt < 10; attempt++) {
        expect(
          (
            await proxied.inject({
              method: 'POST',
              url: '/api/auth/login',
              headers: { ...headers, 'x-forwarded-for': `192.0.2.${attempt + 1}, 100.80.0.7` },
              payload: { email, password: 'incorrect-password' },
            })
          ).statusCode,
        ).toBe(401);
      }
      expect(
        (
          await proxied.inject({
            method: 'POST',
            url: '/api/auth/login',
            headers,
            payload: { email, password },
          })
        ).statusCode,
      ).toBe(429);
      expect(
        (
          await proxied.inject({
            method: 'POST',
            url: '/api/auth/login',
            headers: { ...headers, 'x-forwarded-for': '100.80.0.8' },
            payload: { email, password },
          })
        ).statusCode,
      ).toBe(200);
      expect((await proxied.inject('/api/ready')).json()).toEqual({ status: 'ready' });
    } finally {
      await proxied.close();
    }
  });

  it('scopes boards to members and membership management to owners', async () => {
    const board = await newBoard();
    const memberHeaders = { cookie: accounts[1]!.cookie };
    expect(
      (await app.inject({ url: `/api/boards/${board.id}`, headers: memberHeaders })).statusCode,
    ).toBe(404);
    const add = await app.inject({
      method: 'POST',
      url: `/api/boards/${board.id}/members`,
      headers: { cookie: accounts[0]!.cookie },
      payload: { email: accounts[1]!.user.email },
    });
    expect(add.statusCode).toBe(201);
    expect(add.json<BoardSnapshot>().members).toHaveLength(2);
    expect(
      (await app.inject({ url: `/api/boards/${board.id}`, headers: memberHeaders })).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/boards/${board.id}/members`,
          headers: memberHeaders,
          payload: { email: accounts[2]!.user.email },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (await app.inject({ url: `/api/boards/${board.id}?since=1`, headers: memberHeaders }))
        .statusCode,
    ).toBe(204);
  });

  it('persists permanent tip dismissal for the authenticated account across sessions', async () => {
    expect((await app.inject('/api/me/preferences')).statusCode).toBe(401);
    expect(
      (await app.inject({ method: 'POST', url: '/api/me/preferences/dismiss-tips', payload: {} }))
        .statusCode,
    ).toBe(401);
    const headers = { cookie: accounts[0]!.cookie };
    expect((await app.inject({ url: '/api/me/preferences', headers })).json()).toMatchObject({
      tipsDismissed: false,
    });
    const dismiss = () =>
      app.inject({ method: 'POST', url: '/api/me/preferences/dismiss-tips', headers, payload: {} });
    expect((await dismiss()).json()).toEqual({ tipsDismissed: true });
    expect((await dismiss()).json()).toEqual({ tipsDismissed: true });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/me/preferences/dismiss-tips',
          headers,
          payload: { tipsDismissed: false },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({ url: '/api/me/preferences', headers: { cookie: accounts[1]!.cookie } })
      ).json(),
    ).toMatchObject({ tipsDismissed: false });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/me/preferences/dismiss-tips',
          headers: { ...headers, 'x-teamboard-user': accounts[1]!.user.id },
          payload: {},
        })
      ).statusCode,
    ).toBe(401);
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: accounts[0]!.user.email, password },
    });
    const cookie = String(login.headers['set-cookie']).split(';')[0]!;
    expect(
      (await app.inject({ url: '/api/me/preferences', headers: { cookie } })).json(),
    ).toMatchObject({
      tipsDismissed: true,
    });
  });

  it('serializes simultaneous writes, merges different fields, and rejects stale competing edits', async () => {
    const board = await newBoard();
    const creation = createTask(board);
    const created = (await send(board, creation)).json<Result>().snapshot;
    const task = created.tasks[0]!;
    const operation = (changes: { title?: string; description?: string }): Operation => ({
      id: randomUUID(),
      type: 'update',
      taskId: task.id,
      changes,
      expected: expectedFor(task, changes),
    });
    const results = await Promise.all([
      send(board, operation({ title: 'New title' })),
      send(board, operation({ description: 'New description' })),
    ]);
    expect(results.map((result) => result.json<Result>().receipt.status)).toEqual([
      'applied',
      'applied',
    ]);
    const conflict = (await send(board, operation({ title: 'Stale title' }))).json<Result>();
    expect(conflict.receipt.status).toBe('conflict');
    expect(conflict.snapshot.tasks[0]).toMatchObject({
      title: 'New title',
      description: 'New description',
    });
    expect(conflict.snapshot.revision).toBe(3);
    const malformed = await app.inject({
      method: 'POST',
      url: `/api/boards/${board.id}/operations`,
      headers: { cookie: accounts[0]!.cookie },
      payload: { ...operation({ title: 'Invalid' }), expected: {} },
    });
    expect(malformed.statusCode).toBe(400);
    const invalidPosition = createTask(board);
    invalidPosition.task.position = '0';
    expect((await send(board, invalidPosition)).statusCode).toBe(400);
  });

  it('persists private sidebar and per-board views across server instances and rejects nonmember changes atomically', async () => {
    const first = await newBoard();
    const second = await newBoard();
    const headers = { cookie: accounts[0]!.cookie };
    expect((await app.inject('/api/me/layout')).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/me/layout',
          payload: { sidebarCollapsed: true },
        })
      ).statusCode,
    ).toBe(401);
    expect((await app.inject({ url: '/api/me/layout', headers })).json()).toEqual({
      sidebarCollapsed: null,
      boardViews: {},
    });
    const save = (payload: unknown) =>
      app.inject({ method: 'POST', url: '/api/me/layout', headers, payload: payload as object });
    expect(
      (await save({ sidebarCollapsed: true, boardViews: { [first.id]: 'lanes' } })).statusCode,
    ).toBe(200);
    const expected = {
      sidebarCollapsed: true,
      boardViews: { [first.id]: 'lanes', [second.id]: 'board' },
    };
    expect((await save({ boardViews: { [second.id]: 'board' } })).json()).toEqual(expected);
    expect(
      (await save({ sidebarCollapsed: false, boardViews: { [randomUUID()]: 'lanes' } })).statusCode,
    ).toBe(404);
    expect((await save({ boardViews: { [first.id]: 'unknown' } })).statusCode).toBe(400);
    expect((await app.inject({ url: '/api/me/layout', headers })).json()).toEqual(expected);
    expect(
      (
        await app.inject({ url: '/api/me/layout', headers: { cookie: accounts[1]!.cookie } })
      ).json(),
    ).toEqual({ sidebarCollapsed: null, boardViews: {} });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/me/layout',
          headers: { ...headers, 'x-teamboard-user': accounts[1]!.user.id },
          payload: { sidebarCollapsed: false },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (await app.inject({ url: `/api/boards/${first.id}`, headers })).json<BoardSnapshot>()
        .revision,
    ).toBe(0);
    const restarted = await buildApp({ db: connection.db });
    try {
      expect((await restarted.inject({ url: '/api/me/layout', headers })).json()).toEqual(expected);
    } finally {
      await restarted.close();
    }
  });

  it('deduplicates retries transactionally and never resurrects deleted tasks', async () => {
    const board = await newBoard();
    const creation = createTask(board);
    const first = (await send(board, creation)).json<Result>();
    const retry = (await send(board, creation)).json<Result>();
    expect(retry).toEqual(first);
    const task = first.snapshot.tasks[0]!;
    const deletion: Operation = {
      id: randomUUID(),
      type: 'delete',
      taskId: task.id,
      expectedVersion: task.version,
    };
    expect((await send(board, deletion)).json<Result>().receipt.status).toBe('applied');
    const stale: Operation = {
      id: randomUUID(),
      type: 'update',
      taskId: task.id,
      changes: { title: 'Offline title' },
      expected: expectedFor(task, { title: 'Offline title' }),
    };
    const result = (await send(board, stale)).json<Result>();
    expect(result.receipt.status).toBe('rejected');
    expect(result.snapshot.tasks).toHaveLength(0);
    expect((await send(board, creation)).json<Result>().snapshot.tasks).toHaveLength(0);
  });

  it('rejects foreign columns, nonmember assignees, and cross-board task IDs', async () => {
    const board = await newBoard();
    const other = await newBoard();
    const foreignColumn = createTask(board);
    foreignColumn.task.columnId = other.columns[0]!.id;
    expect((await send(board, foreignColumn)).json<Result>().receipt.status).toBe('rejected');
    const foreignAssignee = createTask(board);
    foreignAssignee.task.assigneeId = accounts[2]!.user.id;
    expect((await send(board, foreignAssignee)).json<Result>().receipt.status).toBe('rejected');
    const creation = createTask(board);
    await send(board, creation);
    const collision = { ...createTask(other), taskId: creation.taskId };
    expect((await send(other, collision)).json<Result>().receipt.status).toBe('rejected');
  });

  it('budgets API requests per account, so teammates behind one address do not share a limit', async () => {
    const limited = await buildApp({ db: connection.db, rateLimit: { api: 3, auth: 10 } });
    try {
      const list = (cookie?: string) =>
        limited.inject({ url: '/api/boards', headers: cookie ? { cookie } : {} });
      for (let request = 0; request < 3; request++)
        expect((await list(accounts[0]!.cookie)).statusCode).toBe(200);
      expect((await list(accounts[0]!.cookie)).statusCode).toBe(429);
      // Same client address, different account: its own budget.
      expect((await list(accounts[1]!.cookie)).statusCode).toBe(200);
      // Requests without a valid session share the per-address budget.
      const forged = `teamboard_session=${'f'.repeat(64)}`;
      for (let request = 0; request < 3; request++)
        expect((await list(request % 2 ? forged : undefined)).statusCode).toBe(401);
      expect((await list(forged)).statusCode).toBe(429);
    } finally {
      await limited.close();
    }
  });

  it('rejects new accounts when registration is closed, while existing accounts sign in', async () => {
    const closed = await buildApp({ db: connection.db, registration: 'closed' });
    try {
      expect((await closed.inject('/api/auth/options')).json()).toEqual({ registration: 'closed' });
      expect((await app.inject('/api/auth/options')).json()).toEqual({ registration: 'open' });
      const attempt = await closed.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { name: 'Mallory', email: `${randomUUID()}@example.com`, password },
      });
      expect(attempt.statusCode).toBe(403);
      expect(attempt.json<{ message: string }>().message).toContain('does not accept new accounts');
      const login = await closed.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email: accounts[1]!.user.email, password },
      });
      expect(login.statusCode).toBe(200);
    } finally {
      await closed.close();
    }
  });

  it('stores password cost parameters and upgrades older hashes on sign-in', async () => {
    const auth = await buildApp({ db: connection.db });
    try {
      const email = `${randomUUID()}@example.com`;
      const registered = await auth.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { name: 'Legacy', email, password },
      });
      const id = registered.json<User>().id;
      const stored = async () =>
        (await connection.db.select().from(users).where(eq(users.id, id)))[0]!.passwordHash;
      expect(await stored()).toMatch(/^scrypt\$32768\$8\$3\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
      // The format used before cost parameters were recorded.
      const salt = randomBytes(16).toString('hex');
      const legacy = `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
      await connection.db.update(users).set({ passwordHash: legacy }).where(eq(users.id, id));
      expect(needsRehash(legacy)).toBe(true);
      const login = (secret: string) =>
        auth.inject({
          method: 'POST',
          url: '/api/auth/login',
          payload: { email, password: secret },
        });
      expect((await login('incorrect-password')).statusCode).toBe(401);
      expect(await stored()).toBe(legacy);
      expect((await login(password)).statusCode).toBe(200);
      const upgraded = await stored();
      expect(upgraded).toMatch(/^scrypt\$/);
      expect(needsRehash(upgraded)).toBe(false);
      expect((await login(password)).statusCode).toBe(200);
    } finally {
      await auth.close();
    }
  });

  it('returns board members in a stable name order', async () => {
    const board = await newBoard(2);
    for (const account of [1, 0])
      await app.inject({
        method: 'POST',
        url: `/api/boards/${board.id}/members`,
        headers: { cookie: accounts[2]!.cookie },
        payload: { email: accounts[account]!.user.email },
      });
    const snapshot = await app.inject({
      url: `/api/boards/${board.id}`,
      headers: { cookie: accounts[2]!.cookie },
    });
    expect(snapshot.json<BoardSnapshot>().members.map((member) => member.name)).toEqual([
      'Alice',
      'Bob',
      'Casey',
    ]);
  });

  async function sendBatch(board: BoardSnapshot, operations: unknown[], account = 0) {
    return app.inject({
      method: 'POST',
      url: `/api/boards/${board.id}/operations/batch`,
      headers: { cookie: accounts[account]!.cookie },
      payload: { operations },
    });
  }

  it('applies a batch in one transaction with a receipt per operation, and deduplicates retries', async () => {
    const board = await newBoard();
    const other = await newBoard();
    const creation = createTask(board, 'Batched');
    const rename: Operation = {
      id: randomUUID(),
      type: 'update',
      taskId: creation.taskId,
      changes: { title: 'Renamed in the same batch' },
      // Depends on the creation earlier in the same batch.
      expected: { title: creation.id },
    };
    const conflicting: Operation = { ...rename, id: randomUUID(), changes: { title: 'Stale' } };
    const foreignColumn = createTask(board);
    foreignColumn.task.columnId = other.columns[0]!.id;
    const otherCreation = createTask(other);
    await send(other, otherCreation);
    // Reusing another board's operation ID or task ID is refused for that operation only.
    const reusedId = { ...createTask(board), id: otherCreation.id };
    const reusedTask = { ...createTask(board), taskId: otherCreation.taskId };
    const batch = [creation, rename, conflicting, foreignColumn, reusedId, reusedTask, creation];
    const response = await sendBatch(board, batch);
    expect(response.statusCode).toBe(200);
    const result = response.json<FullBatch>();
    expect(result.receipts.map((receipt) => [receipt.operationId, receipt.status])).toEqual([
      [creation.id, 'applied'],
      [rename.id, 'applied'],
      [conflicting.id, 'conflict'],
      [foreignColumn.id, 'rejected'],
      [reusedId.id, 'rejected'],
      [reusedTask.id, 'rejected'],
      [creation.id, 'applied'],
    ]);
    expect(result.snapshot.revision).toBe(board.revision + 1);
    expect(result.snapshot.tasks).toEqual([
      expect.objectContaining({ id: creation.taskId, title: 'Renamed in the same batch' }),
    ]);
    // A retry of the whole batch returns the stored receipts and changes nothing.
    const retry = (await sendBatch(board, batch)).json<FullBatch>();
    expect(retry).toEqual(result);
    // The single-operation endpoint shares the receipts.
    expect((await send(board, rename)).json<Result>().receipt.status).toBe('applied');
  });

  it('refuses invalid batches as a whole and accepts large ones up to the limit', async () => {
    const board = await newBoard();
    const valid = createTask(board, 'Valid');
    const invalid = { ...createTask(board), task: { ...createTask(board).task, title: '' } };
    expect((await sendBatch(board, [valid, invalid])).statusCode).toBe(400);
    expect((await sendBatch(board, [])).statusCode).toBe(400);
    const tooMany = Array.from({ length: OPERATION_BATCH_LIMIT + 1 }, () => createTask(board));
    expect((await sendBatch(board, tooMany)).statusCode).toBe(400);
    const snapshot = await app.inject({
      url: `/api/boards/${board.id}`,
      headers: { cookie: accounts[0]!.cookie },
    });
    expect(snapshot.json<BoardSnapshot>().tasks).toHaveLength(0);
    // A full batch with long descriptions fits the batch request limit.
    const large = Array.from({ length: 50 }, (_, index) => {
      const creation = createTask(board, `Long ${index}`);
      creation.task.description = 'x'.repeat(10_000);
      return creation;
    });
    const result = await sendBatch(board, large);
    expect(result.statusCode).toBe(200);
    expect(result.json<FullBatch>().snapshot.tasks).toHaveLength(50);
    expect((await sendBatch(board, [createTask(board)], 2)).statusCode).toBe(404);
  });

  it('flags a full snapshot as a reset when the client is ahead of the server', async () => {
    const board = await newBoard();
    const read = (since: number) =>
      app.inject({
        url: `/api/boards/${board.id}?since=${since}`,
        headers: { cookie: accounts[0]!.cookie },
      });
    expect((await read(board.revision)).statusCode).toBe(204);
    await send(board, createTask(board));
    const behind = (await read(board.revision)).json<BoardRead>();
    expect(behind.revision).toBe(board.revision + 1);
    expect(behind.reset).toBeUndefined();
    // A client that saw revision 40 talks to a server restored from an older backup.
    const ahead = (await read(40)).json<BoardRead>();
    expect(ahead).toMatchObject({ reset: true, revision: board.revision + 1 });
    expect(ahead.tasks).toHaveLength(1);
  });

  it('removes expired sessions and receipts older than the retention period', async () => {
    const board = await newBoard();
    const old = createTask(board);
    const recent = createTask(board);
    await send(board, old);
    await send(board, recent);
    const now = new Date();
    await connection.db
      .update(operations)
      .set({ createdAt: new Date(now.getTime() - 91 * 24 * 60 * 60 * 1000) })
      .where(eq(operations.id, old.id));
    const expired = randomBytes(32).toString('hex');
    await connection.db.insert(sessions).values({
      tokenHash: expired,
      userId: accounts[0]!.user.id,
      expiresAt: new Date(now.getTime() - 1000),
    });
    expect(await pruneOperationReceipts(connection.db, 0, now)).toBe(0);
    expect(await pruneOperationReceipts(connection.db, 90, now)).toBeGreaterThanOrEqual(1);
    const remaining = await connection.db
      .select({ id: operations.id })
      .from(operations)
      .where(inArray(operations.id, [old.id, recent.id]));
    expect(remaining.map((row) => row.id)).toEqual([recent.id]);
    expect(await cleanExpiredSessions(connection.db, now)).toBeGreaterThanOrEqual(1);
    expect(
      await connection.db.select().from(sessions).where(eq(sessions.tokenHash, expired)),
    ).toEqual([]);
    // Signed-in accounts are unaffected.
    expect(
      (await app.inject({ url: '/api/boards', headers: { cookie: accounts[0]!.cookie } }))
        .statusCode,
    ).toBe(200);
  });

  it('stores all synchronized preferences in one per-account document', async () => {
    const register = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { name: 'Quinn', email: `${randomUUID()}@example.com`, password },
    });
    const headers = { cookie: String(register.headers['set-cookie']).split(';')[0]! };
    const board = (
      await app.inject({ method: 'POST', url: '/api/boards', headers, payload: { name: 'Q' } })
    ).json<BoardSnapshot>();
    const read = async () =>
      (await app.inject({ url: '/api/me/preferences', headers })).json<AccountPreferences>();
    const save = (payload: object) =>
      app.inject({ method: 'POST', url: '/api/me/preferences', headers, payload });
    expect(await read()).toEqual({
      sidebarCollapsed: null,
      boardViews: {},
      tipsDismissed: false,
      shortcuts: {},
      laneOrders: {},
      vimMode: false,
      vimConfig: '',
      formFields: {},
    });
    expect((await save({})).statusCode).toBe(400);
    // Tips can never be turned back on, and unknown fields are refused.
    expect((await save({ tipsDismissed: false })).statusCode).toBe(400);
    expect((await save({ theme: 'dark' })).statusCode).toBe(400);
    // A view for a board the account cannot open is ignored; the other changes still apply.
    expect(
      (await save({ sidebarCollapsed: true, boardViews: { [randomUUID()]: 'lanes' } })).json(),
    ).toEqual({
      sidebarCollapsed: true,
      boardViews: {},
      tipsDismissed: false,
      shortcuts: {},
      laneOrders: {},
      vimMode: false,
      vimConfig: '',
      formFields: {},
    });
    const document = {
      sidebarCollapsed: true,
      boardViews: { [board.id]: 'lanes' },
      tipsDismissed: true,
      shortcuts: {},
      laneOrders: {},
      vimMode: false,
      vimConfig: '',
      formFields: {},
    };
    expect((await save(document)).json()).toEqual(document);
    expect((await save({ sidebarCollapsed: false })).json()).toEqual({
      ...document,
      sidebarCollapsed: false,
    });
    // Earlier clients' endpoints read and write the same document.
    expect((await app.inject({ url: '/api/me/layout', headers })).json()).toEqual({
      sidebarCollapsed: false,
      boardViews: { [board.id]: 'lanes' },
    });
    // Lane orders are per account and board; a board the account cannot open is ignored.
    const lanes = [randomUUID(), randomUUID()];
    expect(
      (await save({ laneOrders: { [board.id]: lanes, [randomUUID()]: lanes } })).json(),
    ).toMatchObject({ laneOrders: { [board.id]: lanes } });
    expect((await read()).laneOrders).toEqual({ [board.id]: lanes });
    expect((await save({ laneOrders: { [board.id]: [lanes[0], lanes[0]] } })).statusCode).toBe(400);
    // Hidden task form fields merge per field.
    await save({ formFields: { status: false } });
    expect((await save({ formFields: { dueDate: false } })).json()).toMatchObject({
      formFields: { status: false, dueDate: false },
    });
    expect((await save({ formFields: { labels: false } })).statusCode).toBe(400);
    // Shortcuts merge per action; a choice equal to the default is stored as the default.
    expect((await save({ shortcuts: { add: 'n', search: null } })).json()).toMatchObject({
      shortcuts: { add: 'n', search: null },
    });
    expect((await save({ shortcuts: { add: 'q', advance: 'x' } })).json()).toMatchObject({
      shortcuts: { search: null, advance: 'x' },
    });
    expect((await read()).shortcuts).toEqual({ search: null, advance: 'x' });
    for (const shortcuts of [{ add: 'ab' }, { add: ' ' }, { jump: 'z' }, {}])
      expect((await save({ shortcuts })).statusCode).toBe(400);
    expect((await app.inject({ url: '/api/me/preferences', headers: {} })).statusCode).toBe(401);
  });

  describe('board administration', () => {
    // These tests register many accounts, more than the sign-up rate limit allows.
    let admin: FastifyInstance;
    beforeAll(async () => {
      admin = await buildApp({ db: connection.db, rateLimit: { api: 1000, auth: 1000 } });
    });
    afterAll(async () => {
      await admin?.close();
    });
    async function freshAccount(name: string) {
      const result = await admin.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { name, email: `${randomUUID()}@example.com`, password },
      });
      return {
        user: result.json<User>(),
        headers: { cookie: String(result.headers['set-cookie']).split(';')[0]! },
      };
    }
    /** A board owned by a new account, with two more members. */
    async function team() {
      const [owner, first, second] = await Promise.all(
        ['Olive', 'Pat', 'Rene'].map((name) => freshAccount(name)),
      );
      let board = (
        await admin.inject({
          method: 'POST',
          url: '/api/boards',
          headers: owner!.headers,
          payload: { name: 'Team board' },
        })
      ).json<BoardSnapshot>();
      for (const member of [first!, second!])
        board = (
          await admin.inject({
            method: 'POST',
            url: `/api/boards/${board.id}/members`,
            headers: owner!.headers,
            payload: { email: member.user.email },
          })
        ).json<BoardSnapshot>();
      return { owner: owner!, first: first!, second: second!, board };
    }
    const call = (
      method: 'GET' | 'PATCH' | 'DELETE' | 'PUT' | 'POST',
      url: string,
      headers: Record<string, string>,
      payload?: object,
    ) => admin.inject({ method, url: `/api/boards/${url}`, headers, payload });

    it('lets only the owner rename the board, and members see the new name', async () => {
      const { owner, first, board } = await team();
      expect((await call('PATCH', board.id, first.headers, { name: 'Mine' })).statusCode).toBe(403);
      expect((await call('PATCH', board.id, owner.headers, { name: ' ' })).statusCode).toBe(400);
      const renamed = (
        await call('PATCH', board.id, owner.headers, { name: 'Launch 2.0' })
      ).json<BoardSnapshot>();
      expect(renamed).toMatchObject({ name: 'Launch 2.0', revision: board.revision + 1 });
      const seen = await call('GET', `${board.id}?since=${board.revision}`, first.headers);
      expect(seen.json<BoardSnapshot>().name).toBe('Launch 2.0');
      const list = await admin.inject({ url: '/api/boards', headers: first.headers });
      expect(list.json<BoardSummary[]>().find((item) => item.id === board.id)?.name).toBe(
        'Launch 2.0',
      );
    });

    it('removes members, unassigns their tasks, and turns their offline edits into conflicts', async () => {
      const { owner, first, second, board } = await team();
      const creation = createTask(board);
      creation.task.assigneeId = first.user.id;
      const created = (
        await call('POST', `${board.id}/operations`, owner.headers, creation)
      ).json<Result>();
      const task = created.snapshot.tasks[0]!;
      // Members cannot remove others, and nobody can remove a non-member.
      expect(
        (await call('DELETE', `${board.id}/members/${second.user.id}`, first.headers)).statusCode,
      ).toBe(403);
      expect(
        (await call('DELETE', `${board.id}/members/${randomUUID()}`, owner.headers)).statusCode,
      ).toBe(404);
      const removed = await call('DELETE', `${board.id}/members/${first.user.id}`, owner.headers);
      expect(removed.statusCode).toBe(200);
      const after = removed.json<BoardSnapshot>();
      expect(after.members.map((member) => member.name)).toEqual(['Olive', 'Rene']);
      expect(after.tasks[0]).toMatchObject({ assigneeId: null });
      expect(after.tasks[0]!.fieldVersions.assigneeId).not.toBe(task.fieldVersions.assigneeId);
      expect(after.tasks[0]!.fieldVersions.title).toBe(task.fieldVersions.title);
      // The removed member loses access; their queued changes are refused.
      expect((await call('GET', board.id, first.headers)).statusCode).toBe(404);
      // A teammate's offline reassignment, made before the removal, now conflicts.
      const reassign: Operation = {
        id: randomUUID(),
        type: 'update',
        taskId: task.id,
        changes: { assigneeId: second.user.id },
        expected: expectedFor(task, { assigneeId: second.user.id }),
      };
      const result = (
        await call('POST', `${board.id}/operations`, second.headers, reassign)
      ).json<Result>();
      expect(result.receipt.status).toBe('conflict');
    });

    it('lets members leave, but not the owner until ownership is transferred', async () => {
      const { owner, first, second, board } = await team();
      expect(
        (await call('DELETE', `${board.id}/members/${owner.user.id}`, owner.headers)).statusCode,
      ).toBe(409);
      const left = await call('DELETE', `${board.id}/members/${second.user.id}`, second.headers);
      expect(left.statusCode).toBe(204);
      expect((await call('GET', board.id, second.headers)).statusCode).toBe(404);
      // Transfer: only the owner can, and only to a member.
      expect(
        (await call('PUT', `${board.id}/owner`, first.headers, { userId: first.user.id }))
          .statusCode,
      ).toBe(403);
      expect(
        (await call('PUT', `${board.id}/owner`, owner.headers, { userId: second.user.id }))
          .statusCode,
      ).toBe(404);
      const transferred = (
        await call('PUT', `${board.id}/owner`, owner.headers, { userId: first.user.id })
      ).json<BoardSnapshot>();
      expect(
        Object.fromEntries(transferred.members.map((member) => [member.name, member.role])),
      ).toEqual({ Olive: 'member', Pat: 'owner' });
      // The former owner is now an ordinary member and can leave.
      expect((await call('PATCH', board.id, owner.headers, { name: 'Not mine' })).statusCode).toBe(
        403,
      );
      expect(
        (await call('DELETE', `${board.id}/members/${owner.user.id}`, owner.headers)).statusCode,
      ).toBe(204);
    });

    it('deletes a board with its tasks and receipts for every member', async () => {
      const { owner, first, board } = await team();
      const creation = createTask(board);
      await call('POST', `${board.id}/operations`, first.headers, creation);
      expect((await call('DELETE', board.id, first.headers)).statusCode).toBe(403);
      expect((await call('DELETE', board.id, owner.headers)).statusCode).toBe(204);
      for (const account of [owner, first])
        expect((await call('GET', board.id, account.headers)).statusCode).toBe(404);
      expect(
        await connection.db.select().from(operations).where(eq(operations.id, creation.id)),
      ).toEqual([]);
      expect((await call('DELETE', board.id, owner.headers)).statusCode).toBe(404);
    });

    it('drops a saved view for a board the account has left instead of failing every preference', async () => {
      const { first, board } = await team();
      await call('DELETE', `${board.id}/members/${first.user.id}`, first.headers);
      const saved = await admin.inject({
        method: 'POST',
        url: '/api/me/preferences',
        headers: first.headers,
        payload: { sidebarCollapsed: true, boardViews: { [board.id]: 'lanes' } },
      });
      expect(saved.statusCode).toBe(200);
      expect(saved.json<AccountPreferences>()).toMatchObject({
        sidebarCollapsed: true,
        boardViews: {},
      });
    });
  });

  describe('change sets', () => {
    const read = (board: BoardSnapshot, query: string, account = 0) =>
      app.inject({
        url: `/api/boards/${board.id}?${query}`,
        headers: { cookie: accounts[account]!.cookie },
      });
    const byId = (snapshot: BoardSnapshot) =>
      [...snapshot.tasks].sort((a, b) => a.id.localeCompare(b.id));
    const rename = (task: BoardSnapshot['tasks'][number], title: string): Operation => ({
      id: randomUUID(),
      type: 'update',
      taskId: task.id,
      changes: { title },
      expected: expectedFor(task, { title }),
    });

    it('sends only changed and deleted tasks since the client revision', async () => {
      let board = await newBoard();
      for (const title of ['Kept', 'Edited', 'Deleted'])
        board = (await send(board, createTask(board, title))).json<Result>().snapshot;
      const base = board;
      const task = (title: string) => base.tasks.find((item) => item.title === title)!;
      await send(board, rename(task('Edited'), 'Edited later'));
      const deleted = task('Deleted');
      await send(board, {
        id: randomUUID(),
        type: 'delete',
        taskId: deleted.id,
        expectedVersion: deleted.version,
      });
      const added = (await send(board, createTask(board, 'Added'))).json<Result>().snapshot;

      const changes = (await read(board, `since=${base.revision}&changes=1`)).json<BoardChanges>();
      expect(changes).toMatchObject({
        kind: 'changes',
        since: base.revision,
        revision: added.revision,
        name: base.name,
        deletedTaskIds: [deleted.id],
      });
      expect(changes.columns).toEqual(base.columns);
      expect(changes.tasks.map((item) => item.title).sort()).toEqual(['Added', 'Edited later']);
      // Applied to the client's board, the changes produce exactly the server's board.
      expect(byId(applyChanges(base, changes))).toEqual(byId(added));
      // Without `changes=1` (earlier clients), the full board is sent.
      const full = (await read(board, `since=${base.revision}`)).json<BoardSnapshot>();
      expect('kind' in full).toBe(false);
      expect(full.tasks).toHaveLength(3);
      expect((await read(board, `since=${added.revision}&changes=1`)).statusCode).toBe(204);
    });

    it('answers a batch with the changes since the given revision', async () => {
      let board = await newBoard();
      for (const title of ['One', 'Two'])
        board = (await send(board, createTask(board, title))).json<Result>().snapshot;
      const creation = createTask(board, 'Three');
      const response = await app.inject({
        method: 'POST',
        url: `/api/boards/${board.id}/operations/batch`,
        headers: { cookie: accounts[0]!.cookie },
        payload: { operations: [creation], since: board.revision },
      });
      const { receipts, changes } = response.json<{ receipts: Receipt[]; changes: BoardChanges }>();
      expect(receipts[0]!.status).toBe('applied');
      expect(changes).toMatchObject({ since: board.revision, revision: board.revision + 1 });
      expect(changes.tasks.map((task) => task.title)).toEqual(['Three']);
      // A client ahead of the server (restored backup) gets the full board as a reset.
      const ahead = await app.inject({
        method: 'POST',
        url: `/api/boards/${board.id}/operations/batch`,
        headers: { cookie: accounts[0]!.cookie },
        payload: { operations: [creation], since: board.revision + 50 },
      });
      expect(ahead.json<{ snapshot: BoardRead }>().snapshot).toMatchObject({
        reset: true,
        revision: board.revision + 1,
      });
    });

    it('includes unassignment by member removal, and a deleted task ID created again', async () => {
      let board = await newBoard();
      await app.inject({
        method: 'POST',
        url: `/api/boards/${board.id}/members`,
        headers: { cookie: accounts[0]!.cookie },
        payload: { email: accounts[1]!.user.email },
      });
      const assigned = createTask(board, 'Assigned');
      assigned.task.assigneeId = accounts[1]!.user.id;
      board = (await send(board, assigned)).json<Result>().snapshot;
      const recreated = board.tasks[0]!;
      const base = board;
      await app.inject({
        method: 'DELETE',
        url: `/api/boards/${board.id}/members/${accounts[1]!.user.id}`,
        headers: { cookie: accounts[0]!.cookie },
      });
      const afterRemoval = (
        await read(board, `since=${base.revision}&changes=1`)
      ).json<BoardChanges>();
      expect(afterRemoval.tasks).toEqual([
        expect.objectContaining({ id: recreated.id, assigneeId: null }),
      ]);
      expect(afterRemoval.members).toHaveLength(1);
      // Delete the task, then create a task with the same ID again.
      const current = applyChanges(base, afterRemoval);
      await send(board, {
        id: randomUUID(),
        type: 'delete',
        taskId: recreated.id,
        expectedVersion: current.tasks[0]!.version,
      });
      const again = { ...createTask(board, 'Back again'), taskId: recreated.id };
      const latest = (await send(board, again)).json<Result>().snapshot;
      const changes = (
        await read(board, `since=${afterRemoval.revision}&changes=1`)
      ).json<BoardChanges>();
      expect(changes.deletedTaskIds).toEqual([recreated.id]);
      expect(byId(applyChanges(current, changes))).toEqual(byId(latest));
    });

    it('sends the full board once deletion records older than the client were pruned', async () => {
      let board = await newBoard();
      board = (await send(board, createTask(board, 'Doomed'))).json<Result>().snapshot;
      const base = board;
      const doomed = board.tasks[0]!;
      await send(board, {
        id: randomUUID(),
        type: 'delete',
        taskId: doomed.id,
        expectedVersion: doomed.version,
      });
      const later = new Date(Date.now() + 91 * 24 * 60 * 60 * 1000);
      expect(await pruneTaskTombstones(connection.db, 90, later)).toBeGreaterThanOrEqual(1);
      const reply = (await read(board, `since=${base.revision}&changes=1`)).json<BoardRead>();
      expect('kind' in reply).toBe(false);
      expect(reply.tasks).toEqual([]);
      // Clients already past the pruned deletion still get changes.
      const current = (await read(board, '')).json<BoardSnapshot>();
      await send(board, createTask(board, 'Fresh'));
      expect(
        (await read(board, `since=${current.revision}&changes=1`)).json<BoardChanges>().kind,
      ).toBe('changes');
    });
  });

  describe('custom columns', () => {
    const layout = (board: BoardSnapshot, payload: object, account = 0) =>
      app.inject({
        method: 'PUT',
        url: `/api/boards/${board.id}/columns`,
        headers: { cookie: accounts[account]!.cookie },
        payload,
      });
    const names = (snapshot: BoardSnapshot) => snapshot.columns.map((column) => column.name);
    const columnTitles = (snapshot: BoardSnapshot, columnId: string) =>
      snapshot.tasks
        .filter((task) => task.columnId === columnId)
        .sort((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : 0))
        .map((task) => task.title);

    it('renames, reorders, and adds columns; only the owner may', async () => {
      const board = (
        await app.inject({
          method: 'POST',
          url: `/api/boards/${(await newBoard()).id}/members`,
          headers: { cookie: accounts[0]!.cookie },
          payload: { email: accounts[1]!.user.email },
        })
      ).json<BoardSnapshot>();
      const [backlog, doing, review, done] = board.columns;
      const added = randomUUID();
      const payload = {
        columns: [
          { id: backlog!.id, name: 'Ideas' },
          { id: added, name: 'Blocked' },
          { id: review!.id, name: 'QA' },
          { id: doing!.id, name: 'Doing' },
          { id: done!.id, name: 'Done' },
        ],
      };
      expect((await layout(board, payload, 1)).statusCode).toBe(403);
      const result = await layout(board, payload);
      expect(result.statusCode).toBe(200);
      const changed = result.json<BoardSnapshot>();
      expect(names(changed)).toEqual(['Ideas', 'Blocked', 'QA', 'Doing', 'Done']);
      expect(changed.columns.map((column) => column.position)).toEqual([0, 1, 2, 3, 4]);
      expect(changed.revision).toBe(board.revision + 1);
      // Members' devices pick the new columns up through change sets.
      const changes = (
        await app.inject({
          url: `/api/boards/${board.id}?since=${board.revision}&changes=1`,
          headers: { cookie: accounts[1]!.cookie },
        })
      ).json<BoardChanges>();
      expect(names(changes as unknown as BoardSnapshot)).toEqual(names(changed));
      // Saving the same layout again changes nothing.
      expect((await layout(changed, payload)).json<BoardSnapshot>().revision).toBe(
        changed.revision,
      );
    });

    it('moves the tasks of a removed column after the chosen column’s tasks', async () => {
      let board = await newBoard();
      const [backlog, doing, review, done] = board.columns;
      const inColumn = (columnId: string, title: string, position: string) => {
        const creation = createTask(board, title);
        creation.task = { ...creation.task, columnId, position };
        return creation;
      };
      for (const creation of [
        inColumn(backlog!.id, 'Backlog first', 'a0'),
        inColumn(doing!.id, 'Doing first', 'a0'),
        inColumn(doing!.id, 'Doing second', 'a1'),
        inColumn(review!.id, 'In review', 'a0'),
      ])
        board = (await send(board, creation)).json<Result>().snapshot;
      const moved = board.tasks.find((task) => task.title === 'Doing first')!;
      const columns = [backlog!, done!].map(({ id, name }) => ({ id, name }));
      // Columns with tasks need a destination, which must be a remaining column.
      for (const moveTasks of [{}, { [doing!.id]: review!.id }, { [doing!.id]: randomUUID() }])
        expect(
          (await layout(board, { columns, moveTasks: { [review!.id]: done!.id, ...moveTasks } }))
            .statusCode,
        ).toBe(400);
      expect(
        (
          await app.inject({
            url: `/api/boards/${board.id}`,
            headers: { cookie: accounts[0]!.cookie },
          })
        ).json<BoardSnapshot>().columns,
      ).toHaveLength(4);
      const result = (
        await layout(board, {
          columns,
          moveTasks: { [doing!.id]: backlog!.id, [review!.id]: backlog!.id },
        })
      ).json<BoardSnapshot>();
      expect(names(result)).toEqual(['Backlog', 'Done']);
      expect(columnTitles(result, backlog!.id)).toEqual([
        'Backlog first',
        'Doing first',
        'Doing second',
        'In review',
      ]);
      // An offline edit that still expects the old column conflicts instead of undoing the move.
      const stale: Operation = {
        id: randomUUID(),
        type: 'update',
        taskId: moved.id,
        changes: { columnId: done!.id },
        expected: expectedFor(moved, { columnId: done!.id }),
      };
      expect((await send(result, stale)).json<Result>().receipt.status).toBe('conflict');
      // A title edit made offline still merges.
      const title: Operation = {
        id: randomUUID(),
        type: 'update',
        taskId: moved.id,
        changes: { title: 'Renamed offline' },
        expected: expectedFor(moved, { title: 'Renamed offline' }),
      };
      expect((await send(result, title)).json<Result>().receipt.status).toBe('applied');
      // A queued task created in the removed column is refused and kept for review.
      expect(
        (await send(result, inColumn(doing!.id, 'Late', 'a5'))).json<Result>().receipt.status,
      ).toBe('rejected');
    });

    it('marks one column as done, keeps it for older clients, and allows none', async () => {
      const board = await newBoard();
      expect(board.columns.map((column) => column.done)).toEqual([false, false, false, true]);
      const [backlog, doing, review, done] = board.columns;
      const columns = [backlog!, doing!, review!, done!].map(({ id, name }) => ({ id, name }));
      const doneIs = (snapshot: BoardSnapshot) =>
        snapshot.columns.filter((column) => column.done).map((column) => column.name);
      expect(
        (await layout(board, { columns: columns.map((column) => ({ ...column, done: true })) }))
          .statusCode,
      ).toBe(400);
      const moved = (
        await layout(board, {
          columns: columns.map((column) => ({ ...column, done: column.id === review!.id })),
        })
      ).json<BoardSnapshot>();
      expect(doneIs(moved)).toEqual(['Review']);
      // An app from before done columns sends no flags; the done column stays.
      const renamed = (
        await layout(moved, {
          columns: columns.map((column) =>
            column.id === review!.id ? { ...column, name: 'Shipped' } : column,
          ),
        })
      ).json<BoardSnapshot>();
      expect(doneIs(renamed)).toEqual(['Shipped']);
      const none = (
        await layout(renamed, {
          columns: renamed.columns.map(({ id, name }) => ({ id, name, done: false })),
        })
      ).json<BoardSnapshot>();
      expect(doneIs(none)).toEqual([]);
      expect(none.revision).toBe(renamed.revision + 1);
    });

    it('validates column lists', async () => {
      const board = await newBoard();
      const other = await newBoard();
      const keep = board.columns.map(({ id, name }) => ({ id, name }));
      for (const columns of [
        [],
        [...keep.slice(0, 3), { ...keep[3]!, name: 'backlog' }],
        [...keep, keep[0]],
        [
          ...keep,
          ...Array.from({ length: 9 }, (_, index) => ({ id: randomUUID(), name: `C${index}` })),
        ],
        [...keep.slice(0, 3), { id: keep[3]!.id, name: '   ' }],
      ])
        expect((await layout(board, { columns })).statusCode).toBe(400);
      // A new column cannot take the ID of another board's column.
      expect(
        (await layout(board, { columns: [...keep, { id: other.columns[0]!.id, name: 'Stolen' }] }))
          .statusCode,
      ).toBe(409);
      expect(
        (await layout(board, { columns: keep.slice(0, 1) })).json<BoardSnapshot>().columns,
      ).toHaveLength(1);
    });
  });

  describe('push notifications', () => {
    // A second, listening instance: changes made through `app` reach its streams through
    // PostgreSQL notifications, as they would across several server instances.
    let live: FastifyInstance;
    let base: string;
    beforeAll(async () => {
      live = await buildApp({ db: connection.db, rateLimit: { api: 1000, auth: 1000 } });
      await live.listen({ port: 0, host: '127.0.0.1' });
      base = `http://127.0.0.1:${(live.server.address() as AddressInfo).port}`;
    });
    afterAll(async () => {
      await live?.close();
    });

    async function subscribe(cookie: string, query = '') {
      const abort = new AbortController();
      const response = await fetch(`${base}/api/events${query}`, {
        headers: { cookie },
        signal: abort.signal,
      });
      const events: { event: string; data: Record<string, unknown> }[] = [];
      let ended = false;
      if (response.ok)
        void (async () => {
          const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
          let buffer = '';
          try {
            for (;;) {
              const { value, done } = await reader.read();
              if (done) break;
              buffer += value;
              let end: number;
              while ((end = buffer.indexOf('\n\n')) >= 0) {
                const block = buffer.slice(0, end);
                buffer = buffer.slice(end + 2);
                const event = /^event: (.*)$/m.exec(block)?.[1];
                const data = /^data: (.*)$/m.exec(block)?.[1];
                if (event && data) events.push({ event, data: JSON.parse(data) });
              }
            }
          } catch {
            /* aborted */
          }
          ended = true;
        })();
      const until = async (check: () => boolean) => {
        for (let waited = 0; !check(); waited += 20) {
          if (waited > 3000) throw new Error('Timed out waiting for a push event.');
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      };
      return {
        response,
        events,
        ended: () => ended,
        until,
        next: (event: string, boardId?: string) =>
          until(() =>
            events.some(
              (item) => item.event === event && (!boardId || item.data.boardId === boardId),
            ),
          ),
        close: () => abort.abort(),
      };
    }
    const cookie = (account: number) => accounts[account]!.cookie;

    it('announces committed changes only to the board’s members', async () => {
      const board = (
        await app.inject({
          method: 'POST',
          url: `/api/boards/${(await newBoard()).id}/members`,
          headers: { cookie: cookie(0) },
          payload: { email: accounts[1]!.user.email },
        })
      ).json<BoardSnapshot>();
      const member = await subscribe(cookie(1), `?user=${accounts[1]!.user.id}`);
      const outsider = await subscribe(cookie(2));
      try {
        expect(member.response.headers.get('content-type')).toContain('text/event-stream');
        const result = (await send(board, createTask(board))).json<Result>();
        const revisions = () =>
          member.events
            .filter((item) => item.event === 'board' && item.data.boardId === board.id)
            .map((item) => item.data.revision as number);
        // The hint for adding the member may also arrive, since delivery is asynchronous.
        await member.until(() => revisions().includes(result.snapshot.revision));
        // A conflict or refusal changes nothing and announces nothing.
        const stale = { ...createTask(board), taskId: result.snapshot.tasks[0]!.id };
        await send(board, stale);
        // Renames also change the members' board lists.
        await app.inject({
          method: 'PATCH',
          url: `/api/boards/${board.id}`,
          headers: { cookie: cookie(0) },
          payload: { name: 'Renamed live' },
        });
        await member.until(() => revisions().includes(result.snapshot.revision + 1));
        // The rename's board-list hint follows its revision hint.
        await member.until(() => {
          const renamed = member.events.findIndex(
            (item) => item.event === 'board' && item.data.revision === result.snapshot.revision + 1,
          );
          return member.events.slice(renamed + 1).some((item) => item.event === 'boards');
        });
        // The refused create announced nothing; the rename did.
        expect(revisions().filter((revision) => revision >= result.snapshot.revision)).toEqual([
          result.snapshot.revision,
          result.snapshot.revision + 1,
        ]);
        expect(outsider.events.filter((item) => item.data.boardId === board.id)).toEqual([]);
      } finally {
        member.close();
        outsider.close();
      }
    });

    it('tells removed members and every member of a deleted board to refresh their list', async () => {
      const board = (
        await app.inject({
          method: 'POST',
          url: `/api/boards/${(await newBoard()).id}/members`,
          headers: { cookie: cookie(0) },
          payload: { email: accounts[1]!.user.email },
        })
      ).json<BoardSnapshot>();
      const owner = await subscribe(cookie(0));
      const removed = await subscribe(cookie(1));
      try {
        await app.inject({
          method: 'DELETE',
          url: `/api/boards/${board.id}/members/${accounts[1]!.user.id}`,
          headers: { cookie: cookie(0) },
        });
        await removed.next('boards', board.id);
        // A former member hears nothing more about the board's tasks.
        await send(board, createTask(board));
        await owner.until(
          () => owner.events.filter((item) => item.data.boardId === board.id).length >= 2,
        );
        expect(removed.events.filter((item) => item.event === 'board')).toEqual([]);
        await app.inject({
          method: 'DELETE',
          url: `/api/boards/${board.id}`,
          headers: { cookie: cookie(0) },
        });
        await owner.next('boards', board.id);
      } finally {
        owner.close();
        removed.close();
      }
    });

    it('announces preference changes to the account’s other devices', async () => {
      const devices = await subscribe(cookie(0));
      try {
        await app.inject({
          method: 'POST',
          url: '/api/me/preferences',
          headers: { cookie: cookie(0) },
          payload: { sidebarCollapsed: true },
        });
        await devices.next('preferences');
      } finally {
        devices.close();
      }
    });

    it('requires a session for the right account and closes the stream on sign-out', async () => {
      expect((await subscribe('')).response.status).toBe(401);
      expect((await subscribe(cookie(0), `?user=${accounts[1]!.user.id}`)).response.status).toBe(
        401,
      );
      const login = await live.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email: accounts[0]!.user.email, password },
      });
      const session = String(login.headers['set-cookie']).split(';')[0]!;
      const stream = await subscribe(session);
      expect(stream.response.status).toBe(200);
      await live.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: session } });
      await stream.until(stream.ended);
    });
  });

  describe('invitations', () => {
    // These tests register accounts, more than the sign-up rate limit allows.
    let server: FastifyInstance;
    let closed: FastifyInstance;
    beforeAll(async () => {
      const limits = { api: 1000, auth: 1000 };
      server = await buildApp({ db: connection.db, rateLimit: limits });
      closed = await buildApp({ db: connection.db, rateLimit: limits, registration: 'closed' });
    });
    afterAll(async () => {
      await server?.close();
      await closed?.close();
    });
    async function owner() {
      const registered = await server.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { name: 'Owen', email: `${randomUUID()}@example.com`, password },
      });
      const cookie = String(registered.headers['set-cookie']).split(';')[0]!;
      const board = (
        await server.inject({
          method: 'POST',
          url: '/api/boards',
          headers: { cookie },
          payload: { name: 'Invited board' },
        })
      ).json<BoardSnapshot>();
      return { cookie, board };
    }
    const invite = (cookie: string, boardId: string, payload: object = {}) =>
      server.inject({
        method: 'POST',
        url: `/api/boards/${boardId}/invitations`,
        headers: { cookie },
        payload,
      });
    const register = (app: FastifyInstance, payload: object) =>
      app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { name: 'Invitee', email: `${randomUUID()}@example.com`, password, ...payload },
      });
    const cookieOf = (response: { headers: Record<string, unknown> }) =>
      String(response.headers['set-cookie']).split(';')[0]!;

    it('lets the owner create, list, and revoke single-use links', async () => {
      const { cookie, board } = await owner();
      expect((await invite(accounts[1]!.cookie, board.id)).statusCode).toBe(404);
      const created = await invite(cookie, board.id, { email: 'Someone@Example.com' });
      expect(created.statusCode).toBe(201);
      const invitation = created.json<CreatedInvitation>();
      expect(invitation).toMatchObject({ email: 'someone@example.com', invitedBy: 'Owen' });
      expect(invitation.token).toMatch(/^[0-9a-f]{64}$/);
      const list = await server.inject({
        url: `/api/boards/${board.id}/invitations`,
        headers: { cookie },
      });
      // The token is shown only once.
      expect(list.json<InvitationSummary[]>()).toEqual([
        {
          id: invitation.id,
          email: 'someone@example.com',
          invitedBy: 'Owen',
          createdAt: invitation.createdAt,
          expiresAt: invitation.expiresAt,
        },
      ]);
      const preview = await server.inject(`/api/invitations/${invitation.token}`);
      expect(preview.json<InvitationPreview>()).toMatchObject({
        boardName: 'Invited board',
        invitedBy: 'Owen',
        email: 'someone@example.com',
      });
      const revoke = () =>
        server.inject({
          method: 'DELETE',
          url: `/api/boards/${board.id}/invitations/${invitation.id}`,
          headers: { cookie },
        });
      expect((await revoke()).statusCode).toBe(204);
      expect((await revoke()).statusCode).toBe(404);
      expect((await server.inject(`/api/invitations/${invitation.token}`)).statusCode).toBe(404);
      expect((await server.inject(`/api/invitations/not-a-token`)).statusCode).toBe(400);
    });

    it('adds an existing account once, and refuses everyone after that', async () => {
      const { cookie, board } = await owner();
      const { token } = (await invite(cookie, board.id)).json<CreatedInvitation>();
      const accept = (account: string) =>
        server.inject({
          method: 'POST',
          url: `/api/invitations/${token}/accept`,
          headers: { cookie: account },
        });
      expect((await accept('')).statusCode).toBe(401);
      expect((await accept(accounts[1]!.cookie)).json()).toEqual({ boardId: board.id });
      // Accepting twice is harmless; a second account cannot reuse the link.
      expect((await accept(accounts[1]!.cookie)).statusCode).toBe(200);
      expect((await accept(accounts[2]!.cookie)).statusCode).toBe(404);
      const snapshot = (
        await server.inject({ url: `/api/boards/${board.id}`, headers: { cookie } })
      ).json<BoardSnapshot>();
      expect(snapshot.members.map((member) => member.name)).toEqual(['Bob', 'Owen']);
      expect(snapshot.revision).toBe(board.revision + 1);
      expect(
        (
          await server.inject({ url: `/api/boards/${board.id}/invitations`, headers: { cookie } })
        ).json(),
      ).toEqual([]);
    });

    it('restricts a link to its email address', async () => {
      const { cookie, board } = await owner();
      const { token } = (
        await invite(cookie, board.id, { email: accounts[2]!.user.email })
      ).json<CreatedInvitation>();
      const accept = (account: string) =>
        server.inject({
          method: 'POST',
          url: `/api/invitations/${token}/accept`,
          headers: { cookie: account },
        });
      const wrong = await accept(accounts[1]!.cookie);
      expect(wrong.statusCode).toBe(403);
      expect(wrong.json<{ message: string }>().message).toContain(accounts[2]!.user.email);
      expect((await accept(accounts[2]!.cookie)).statusCode).toBe(200);
    });

    it('lets invited people register while registration is closed, and joins them to the board', async () => {
      const { cookie, board } = await owner();
      const invited = `${randomUUID()}@example.com`;
      const other = `${randomUUID()}@example.com`;
      expect((await register(closed, {})).statusCode).toBe(403);
      const { token } = (
        await invite(cookie, board.id, { email: invited })
      ).json<CreatedInvitation>();
      // The account is created only together with the invitation's acceptance.
      expect((await register(closed, { email: other, invitation: token })).statusCode).toBe(403);
      expect(
        (
          await closed.inject({
            method: 'POST',
            url: '/api/auth/login',
            payload: { email: other, password },
          })
        ).statusCode,
      ).toBe(401);
      const registered = await register(closed, {
        email: invited.toUpperCase(),
        invitation: token,
      });
      expect(registered.statusCode).toBe(201);
      const boards = await closed.inject({
        url: '/api/boards',
        headers: { cookie: cookieOf(registered) },
      });
      expect(boards.json<BoardSummary[]>()).toEqual([
        { id: board.id, name: 'Invited board', role: 'member' },
      ]);
      // The link is used up, so it cannot create a second account.
      expect((await register(closed, { invitation: token })).statusCode).toBe(404);
    });

    it('expires links after a week and removes them later', async () => {
      const { cookie, board } = await owner();
      const created = (await invite(cookie, board.id)).json<CreatedInvitation>();
      expect(new Date(created.expiresAt).getTime() - new Date(created.createdAt).getTime()).toBe(
        7 * 24 * 60 * 60 * 1000,
      );
      await connection.db
        .update(invitations)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(invitations.id, created.id));
      expect((await server.inject(`/api/invitations/${created.token}`)).statusCode).toBe(404);
      const accept = await server.inject({
        method: 'POST',
        url: `/api/invitations/${created.token}/accept`,
        headers: { cookie: accounts[1]!.cookie },
      });
      expect(accept.statusCode).toBe(404);
      expect(
        await pruneInvitations(connection.db, new Date(Date.now() + 31 * 24 * 60 * 60 * 1000)),
      ).toBeGreaterThanOrEqual(1);
      expect(
        await connection.db.select().from(invitations).where(eq(invitations.id, created.id)),
      ).toEqual([]);
    });
  });

  describe('account management', () => {
    let server: FastifyInstance;
    const adminEmail = `${randomUUID()}@example.com`;
    beforeAll(async () => {
      server = await buildApp({
        db: connection.db,
        rateLimit: { api: 1000, auth: 1000 },
        adminEmails: [adminEmail],
      });
    });
    afterAll(async () => {
      await server?.close();
    });
    async function signUp(name: string, email = `${randomUUID()}@example.com`) {
      const result = await server.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { name, email, password },
      });
      const cookie = String(result.headers['set-cookie']).split(';')[0]!;
      return { user: result.json<Account>(), cookie, email };
    }
    const signIn = async (email: string, secret = password) =>
      server.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email, password: secret },
      });
    const cookieOf = (response: { headers: Record<string, unknown> }) =>
      String(response.headers['set-cookie']).split(';')[0]!;
    const me = (cookie: string) => server.inject({ url: '/api/auth/me', headers: { cookie } });
    const call = (
      method: 'PATCH' | 'PUT' | 'POST' | 'GET',
      url: string,
      cookie: string,
      payload?: object,
    ) => server.inject({ method, url, headers: { cookie }, payload });

    it('renames an account and announces it on every board it belongs to', async () => {
      const { cookie } = await signUp('Ira');
      const board = (
        await call('POST', '/api/boards', cookie, { name: 'Renamed member board' })
      ).json<BoardSnapshot>();
      const renamed = await call('PATCH', '/api/me', cookie, { name: '  Ira Stone ' });
      expect(renamed.json<Account>()).toMatchObject({ name: 'Ira Stone', admin: false });
      const changes = (
        await call('GET', `/api/boards/${board.id}?since=${board.revision}&changes=1`, cookie)
      ).json<BoardChanges>();
      expect(changes.members.map((member) => member.name)).toEqual(['Ira Stone']);
      expect((await call('PATCH', '/api/me', cookie, { name: '' })).statusCode).toBe(400);
    });

    it('changes the email only with the current password, and never to a taken address', async () => {
      const { cookie } = await signUp('Jo');
      const other = await signUp('Kim');
      const next = `${randomUUID()}@example.com`;
      expect(
        (
          await call('PUT', '/api/me/email', cookie, {
            email: next,
            password: 'wrong-password-123',
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (await call('PUT', '/api/me/email', cookie, { email: other.email, password })).statusCode,
      ).toBe(409);
      // Administrator addresses cannot be taken over.
      expect(
        (await call('PUT', '/api/me/email', cookie, { email: adminEmail, password })).statusCode,
      ).toBe(409);
      const changed = await call('PUT', '/api/me/email', cookie, {
        email: next.toUpperCase(),
        password,
      });
      expect(changed.json<Account>().email).toBe(next);
      expect((await signIn(next)).statusCode).toBe(200);
    });

    it('changes the password and signs out every other session', async () => {
      const { cookie, email } = await signUp('Lee');
      const otherDevice = cookieOf(await signIn(email));
      const newPassword = 'a-brand-new-password';
      expect(
        (
          await call('PUT', '/api/me/password', cookie, {
            currentPassword: 'not-my-password',
            newPassword,
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await call('PUT', '/api/me/password', cookie, {
            currentPassword: password,
            newPassword: 'short',
          })
        ).statusCode,
      ).toBe(400);
      const changed = await call('PUT', '/api/me/password', cookie, {
        currentPassword: password,
        newPassword,
      });
      expect(changed.json()).toEqual({ endedSessions: 1 });
      expect((await me(cookie)).statusCode).toBe(200);
      expect((await me(otherDevice)).statusCode).toBe(401);
      expect((await signIn(email)).statusCode).toBe(401);
      const third = cookieOf(await signIn(email, newPassword));
      expect((await call('POST', '/api/me/sessions/end-others', cookie)).json()).toEqual({
        endedSessions: 1,
      });
      expect((await me(third)).statusCode).toBe(401);
    });

    it('lets administrators manage accounts, but not their own', async () => {
      const admin = await signUp('Admin', adminEmail);
      expect(admin.user.admin).toBe(false);
      // ADMIN_EMAILS is applied at startup to existing accounts.
      expect(await grantAdministrators(connection.db, [adminEmail])).toBe(1);
      expect((await me(admin.cookie)).json<Account>().admin).toBe(true);
      const member = await signUp('Morgan');
      expect((await call('GET', '/api/admin/users', member.cookie)).statusCode).toBe(403);
      const list = (await call('GET', '/api/admin/users', admin.cookie)).json<AdminUser[]>();
      expect(list.find((user) => user.id === member.user.id)).toMatchObject({
        name: 'Morgan',
        admin: false,
        disabled: false,
        boards: 0,
      });
      expect(
        (await call('PATCH', `/api/admin/users/${admin.user.id}`, admin.cookie, { admin: false }))
          .statusCode,
      ).toBe(409);
      const promoted = await call('PATCH', `/api/admin/users/${member.user.id}`, admin.cookie, {
        admin: true,
      });
      expect(promoted.json<AdminUser>()).toMatchObject({ admin: true });
      expect((await call('GET', '/api/admin/users', member.cookie)).statusCode).toBe(200);
      await call('PATCH', `/api/admin/users/${member.user.id}`, admin.cookie, { admin: false });
      expect((await call('GET', '/api/admin/users', member.cookie)).statusCode).toBe(403);
    });

    it('disables an account: its sessions end and it cannot sign in until enabled', async () => {
      const admin = await signUp('Second admin', `${randomUUID()}@example.com`);
      await connection.db.update(users).set({ isAdmin: true }).where(eq(users.id, admin.user.id));
      const target = await signUp('Nico');
      const disabled = await call('PATCH', `/api/admin/users/${target.user.id}`, admin.cookie, {
        disabled: true,
      });
      expect(disabled.json<AdminUser>().disabled).toBe(true);
      expect((await me(target.cookie)).statusCode).toBe(401);
      const refused = await signIn(target.email);
      expect(refused.statusCode).toBe(403);
      expect(refused.json<{ message: string }>().message).toContain('disabled');
      expect(
        (await call('POST', `/api/admin/users/${target.user.id}/password-reset`, admin.cookie))
          .statusCode,
      ).toBe(409);
      await call('PATCH', `/api/admin/users/${target.user.id}`, admin.cookie, { disabled: false });
      expect((await signIn(target.email)).statusCode).toBe(200);
    });

    it('recovers an account with a single-use reset link from an administrator', async () => {
      const admin = await signUp('Reset admin');
      await connection.db.update(users).set({ isAdmin: true }).where(eq(users.id, admin.user.id));
      const target = await signUp('Oakley');
      const create = () =>
        call('POST', `/api/admin/users/${target.user.id}/password-reset`, admin.cookie);
      const first = (await create()).json<PasswordResetLink>();
      const link = (await create()).json<PasswordResetLink>();
      // Only the newest link works.
      expect((await server.inject(`/api/password-resets/${first.token}`)).statusCode).toBe(404);
      expect((await server.inject(`/api/password-resets/${link.token}`)).json()).toEqual({
        name: 'Oakley',
        email: target.email,
      });
      expect(new Date(link.expiresAt).getTime() - Date.now()).toBeGreaterThan(23 * 60 * 60 * 1000);
      const reset = await server.inject({
        method: 'POST',
        url: `/api/password-resets/${link.token}`,
        payload: { password: 'recovered-password-1' },
      });
      expect(reset.statusCode).toBe(200);
      expect(reset.json<Account>().id).toBe(target.user.id);
      // The reset signs in this device and signs out everything else.
      expect((await me(cookieOf(reset))).statusCode).toBe(200);
      expect((await me(target.cookie)).statusCode).toBe(401);
      expect((await signIn(target.email, 'recovered-password-1')).statusCode).toBe(200);
      const again = await server.inject({
        method: 'POST',
        url: `/api/password-resets/${link.token}`,
        payload: { password: 'another-password-12' },
      });
      expect(again.statusCode).toBe(404);
    });
  });

  describe('labels and due dates', () => {
    const setLabels = (board: BoardSnapshot, payload: object, account = 0) =>
      app.inject({
        method: 'PUT',
        url: `/api/boards/${board.id}/labels`,
        headers: { cookie: accounts[account]!.cookie },
        payload,
      });
    async function labelled() {
      const board = (
        await app.inject({
          method: 'POST',
          url: `/api/boards/${(await newBoard()).id}/members`,
          headers: { cookie: accounts[0]!.cookie },
          payload: { email: accounts[1]!.user.email },
        })
      ).json<BoardSnapshot>();
      const [bug, feature] = [randomUUID(), randomUUID()];
      const result = await setLabels(board, {
        labels: [
          { id: bug, name: 'Bug', color: 'red' },
          { id: feature, name: 'Feature', color: 'blue' },
        ],
      });
      return { board: result.json<BoardSnapshot>(), bug, feature };
    }

    it('lets the owner define labels and members see them', async () => {
      const { board, bug } = await labelled();
      expect(board.labels).toEqual([
        { id: bug, name: 'Bug', color: 'red' },
        expect.objectContaining({ name: 'Feature', color: 'blue' }),
      ]);
      expect((await setLabels(board, { labels: [] }, 1)).statusCode).toBe(403);
      for (const labels of [
        [
          { id: randomUUID(), name: 'Same', color: 'red' },
          { id: randomUUID(), name: 'same', color: 'blue' },
        ],
        [{ id: randomUUID(), name: 'Neon', color: 'neon' }],
        [{ id: randomUUID(), name: ' ', color: 'red' }],
        Array.from({ length: 21 }, (_, index) => ({
          id: randomUUID(),
          name: `L${index}`,
          color: 'gray',
        })),
      ])
        expect((await setLabels(board, { labels })).statusCode).toBe(400);
      const changes = (
        await app.inject({
          url: `/api/boards/${board.id}?since=${board.revision - 1}&changes=1`,
          headers: { cookie: accounts[1]!.cookie },
        })
      ).json<BoardChanges>();
      expect(changes.labels.map((label) => label.name)).toEqual(['Bug', 'Feature']);
    });

    it('stores labels and due dates on tasks, validating both', async () => {
      const { board, bug, feature } = await labelled();
      const creation = createTask(board, 'Labelled');
      creation.task = { ...creation.task, labels: [bug], dueDate: '2026-12-31' };
      const created = (await send(board, creation)).json<Result>();
      expect(created.snapshot.tasks[0]).toMatchObject({ labels: [bug], dueDate: '2026-12-31' });
      const task = created.snapshot.tasks[0]!;
      const update = (changes: Partial<BoardSnapshot['tasks'][number]>): Operation => ({
        id: randomUUID(),
        type: 'update',
        taskId: task.id,
        changes,
        expected: expectedFor(task, changes),
      });
      const relabelled = (
        await send(board, update({ labels: [bug, feature], dueDate: null }))
      ).json<Result>();
      expect(relabelled.receipt.status).toBe('applied');
      expect(relabelled.snapshot.tasks[0]).toMatchObject({ labels: [bug, feature], dueDate: null });
      // Unknown labels are refused; impossible dates and duplicates are invalid requests.
      const unknown = createTask(board);
      unknown.task = { ...unknown.task, labels: [randomUUID()] };
      expect((await send(board, unknown)).json<Result>().receipt.status).toBe('rejected');
      for (const task of [
        { dueDate: '2026-02-30' },
        { dueDate: '31.12.2026' },
        { labels: [bug, bug] },
      ]) {
        const invalid = createTask(board);
        invalid.task = { ...invalid.task, ...task };
        expect((await send(board, invalid)).statusCode).toBe(400);
      }
      // Clients from before labels create tasks without them.
      const legacy = createTask(board, 'Old client');
      const { labels: _, dueDate: __, ...oldFields } = legacy.task;
      const response = await app.inject({
        method: 'POST',
        url: `/api/boards/${board.id}/operations`,
        headers: { cookie: accounts[0]!.cookie },
        payload: { ...legacy, task: oldFields },
      });
      expect(
        response.json<Result>().snapshot.tasks.find((item) => item.title === 'Old client'),
      ).toMatchObject({ labels: [], dueDate: null });
    });

    it('takes a removed label off its tasks, turning offline label edits into conflicts', async () => {
      const { board, bug, feature } = await labelled();
      const creation = createTask(board, 'Two labels');
      creation.task = { ...creation.task, labels: [bug, feature] };
      const task = (await send(board, creation)).json<Result>().snapshot.tasks[0]!;
      const removed = (
        await setLabels(board, { labels: [{ id: feature, name: 'Feature', color: 'blue' }] })
      ).json<BoardSnapshot>();
      expect(removed.labels.map((label) => label.name)).toEqual(['Feature']);
      expect(removed.tasks[0]!.labels).toEqual([feature]);
      expect(removed.tasks[0]!.fieldVersions.labels).not.toBe(task.fieldVersions.labels);
      // A teammate's offline label change, based on the old labels, conflicts.
      const stale: Operation = {
        id: randomUUID(),
        type: 'update',
        taskId: task.id,
        changes: { labels: [feature] },
        expected: expectedFor(task, { labels: [feature] }),
      };
      expect((await send(removed, stale)).json<Result>().receipt.status).toBe('conflict');
      // Other fields still merge.
      const title: Operation = {
        id: randomUUID(),
        type: 'update',
        taskId: task.id,
        changes: { title: 'Renamed offline' },
        expected: expectedFor(task, { title: 'Renamed offline' }),
      };
      expect((await send(removed, title)).json<Result>().receipt.status).toBe('applied');
    });
  });
});
