import { resolve } from 'node:path';
import Fastify, { type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import helmet from '@fastify/helmet';
import staticFiles from '@fastify/static';
import { and, eq, gt, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Account } from '../shared/domain.js';
import { authenticatedUser } from './auth.js';
import type { Database } from './database.js';
import { sessions } from './schema.js';
import { normalizePublicOrigin } from './config.js';
import { EventHub } from './events.js';
import { HttpError, type Registration, type RouteContext } from './http.js';
import { authRoutes } from './routes/auth.js';
import { accountRoutes } from './routes/account.js';
import { adminRoutes } from './routes/admin.js';
import { preferenceRoutes } from './routes/preferences.js';
import { boardRoutes } from './routes/boards.js';
import { boardLayoutRoutes } from './routes/board-layout.js';
import { invitationRoutes } from './routes/invitations.js';
import { syncRoutes } from './routes/sync.js';

export interface AppOptions {
  db: Database;
  publicOrigin?: string;
  secureCookies?: boolean;
  serveClient?: boolean;
  logger?: boolean;
  trustProxyHops?: number;
  /** `closed` rejects new account registrations. Existing accounts can still sign in. */
  registration?: Registration;
  /** ADMIN_EMAILS: accounts cannot change their email to one of these. */
  adminEmails?: string[];
  /** Requests per minute: per signed-in user for the API, per client IP for sign-in/registration. */
  rateLimit?: { api: number; auth: number };
}

export async function buildApp(options: AppOptions) {
  const { db } = options;
  const publicOrigin = normalizePublicOrigin(options.publicOrigin ?? 'http://localhost:5173');
  const secureCookies = options.secureCookies ?? publicOrigin.startsWith('https:');
  const trustedHops = options.trustProxyHops ?? 0;
  const registration = options.registration ?? 'open';
  const adminEmails = new Set(options.adminEmails ?? []);
  const limits = options.rateLimit ?? { api: 300, auth: 10 };
  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: 64 * 1024,
    trustProxy: trustedHops ? (_address: string, hop: number) => hop < trustedHops : false,
  });
  // The session lookup is shared by the rate limiter and the route handler of a request.
  const sessionUsers = new WeakMap<FastifyRequest, Promise<Account | undefined>>();
  const sessionUser = (request: FastifyRequest) => {
    let user = sessionUsers.get(request);
    if (!user) {
      user = authenticatedUser(db, request);
      sessionUsers.set(request, user);
    }
    return user;
  };
  const events = new EventHub(
    db,
    async (hash) =>
      (
        await db
          .select({ hash: sessions.tokenHash })
          .from(sessions)
          .where(and(eq(sessions.tokenHash, hash), gt(sessions.expiresAt, new Date())))
      ).length > 0,
    app.log,
  );
  await events.start();
  // Before the server stops: open streams would keep it from closing, and the listening
  // connection would keep an `onClose` hook that ends the database pool waiting forever.
  app.addHook('preClose', () => events.close());
  const clientKey = (request: FastifyRequest) => `ip:${request.ip}`;
  const authRateLimit = {
    config: { rateLimit: { max: limits.auth, timeWindow: '1 minute', keyGenerator: clientKey } },
  };
  await app.register(cookie);
  await app.register(rateLimit, {
    max: limits.api,
    timeWindow: '1 minute',
    // Budget the API per account, so a team behind one proxy or office NAT does not share a
    // single budget. Requests without a valid session fall back to the client IP.
    keyGenerator: async (request) => {
      if (!request.url.startsWith('/api/')) return clientKey(request);
      const user = await sessionUser(request).catch(() => undefined);
      return user ? `user:${user.id}` : clientKey(request);
    },
    // Loading application assets/PWA precaches must not exhaust the API budget.
    allowList: (request) => !request.url.startsWith('/api/'),
  });
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        upgradeInsecureRequests: null,
      },
    },
    // Local HTTP is supported; a TLS reverse proxy should provide HSTS in production.
    strictTransportSecurity: publicOrigin.startsWith('https:'),
  });
  app.addHook('onRequest', async (request, reply) => {
    if (request.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      if (
        (request.headers.origin && request.headers.origin !== publicOrigin) ||
        request.headers['sec-fetch-site'] === 'cross-site'
      ) {
        throw new HttpError(403, 'Request origin is not allowed.');
      }
    }
  });
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof z.ZodError) {
      return reply.code(400).send({ message: error.issues[0]?.message ?? 'Invalid request.' });
    }
    const status =
      error instanceof HttpError
        ? error.statusCode
        : typeof error === 'object' && error !== null && 'statusCode' in error
          ? Number(error.statusCode)
          : 500;
    if (status >= 500) request.log.error(error);
    return reply.code(status).send({
      message:
        status >= 500
          ? 'The server could not complete the request.'
          : error instanceof Error
            ? error.message
            : 'Invalid request.',
    });
  });
  const requireUser = async (request: FastifyRequest) => {
    const user = await sessionUser(request);
    if (!user) throw new HttpError(401, 'Sign in to synchronize your boards.');
    if (request.headers['x-teamboard-user'] && request.headers['x-teamboard-user'] !== user.id) {
      throw new HttpError(
        401,
        'The signed-in account changed. Reconnect with the original account to synchronize these changes.',
      );
    }
    return user;
  };
  app.get('/api/health', async () => ({ status: 'ok' }));
  app.get('/api/ready', async (_request, reply) => {
    try {
      await db.execute(sql`select 1`);
      return { status: 'ready' };
    } catch {
      return reply.code(503).send({ status: 'unavailable' });
    }
  });
  const context: RouteContext = {
    app,
    db,
    events,
    registration,
    secureCookies,
    adminEmails,
    authRateLimit,
    requireUser,
  };
  for (const register of [
    authRoutes,
    accountRoutes,
    adminRoutes,
    preferenceRoutes,
    boardRoutes,
    boardLayoutRoutes,
    invitationRoutes,
    syncRoutes,
  ])
    register(context);
  if (options.serveClient) {
    await app.register(staticFiles, {
      root: resolve('dist/client'),
      wildcard: false,
      setHeaders(response, filePath) {
        response.header(
          'Cache-Control',
          filePath.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
        );
      },
    });
    app.setNotFoundHandler((request, reply) => {
      if (
        request.url.startsWith('/api/') ||
        request.method !== 'GET' ||
        !request.headers.accept?.includes('text/html')
      ) {
        return reply.code(404).send({ message: 'Not found.' });
      }
      return reply.header('Cache-Control', 'no-cache').sendFile('index.html');
    });
  }
  return app;
}
