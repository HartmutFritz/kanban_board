import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Account } from '../shared/domain.js';
import type { Database } from './database.js';
import type { EventHub } from './events.js';

/** An error whose message is meant for the person using the app. */
export class HttpError extends Error {
  constructor(
    public statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

export type Registration = 'open' | 'closed';

/** What every group of routes gets from `buildApp`. */
export interface RouteContext {
  app: FastifyInstance;
  db: Database;
  events: EventHub;
  registration: Registration;
  secureCookies: boolean;
  /** ADMIN_EMAILS: addresses no other account may change to. */
  adminEmails: ReadonlySet<string>;
  /** Route options with the stricter limit of sign-in and other guessable requests. */
  authRateLimit: { config: { rateLimit: object } };
  /** The signed-in account; throws 401 without one. */
  requireUser: (request: FastifyRequest) => Promise<Account>;
}
