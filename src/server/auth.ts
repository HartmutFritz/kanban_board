import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { and, eq, gt, inArray, isNull } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Account } from '../shared/domain.js';
import type { Database } from './database.js';
import { sessions, users } from './schema.js';

const scrypt = promisify(scryptCallback) as (
  password: string,
  salt: string,
  length: number,
  options: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>;
export const SESSION_COOKIE = 'teamboard_session';
const SESSION_SECONDS = 60 * 60 * 24 * 30;
export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');

interface ScryptCost {
  N: number;
  r: number;
  p: number;
}
// OWASP-equivalent to N=2^17, r=8, p=1, using 32 MiB per hash instead of 128 MiB, which suits
// small homelab servers. Stored hashes record their cost, so it can be raised later.
const PASSWORD_COST: ScryptCost = { N: 2 ** 15, r: 8, p: 3 };
// Hashes created before costs were recorded: `salt:key` with Node's scrypt defaults.
const LEGACY_COST: ScryptCost = { N: 2 ** 14, r: 8, p: 1 };
const KEY_LENGTH = 64;

async function derive(password: string, salt: string, cost: ScryptCost) {
  return scrypt(password, salt, KEY_LENGTH, { ...cost, maxmem: 256 * cost.N * cost.r });
}

interface ParsedHash {
  cost: ScryptCost;
  salt: string;
  key: string;
}
function parseHash(hash: string): ParsedHash | undefined {
  const parts = hash.split('$');
  if (parts.length === 6 && parts[0] === 'scrypt') {
    const [N, r, p] = parts.slice(1, 4).map(Number) as [number, number, number];
    // Reject absurd costs from a corrupted row instead of exhausting server memory.
    if (![N, r, p].every(Number.isSafeInteger) || N > 2 ** 20 || r > 32 || p > 16) return;
    return { cost: { N, r, p }, salt: parts[4]!, key: parts[5]! };
  }
  const [salt, key] = hash.split(':');
  return salt && key ? { cost: LEGACY_COST, salt, key } : undefined;
}

/** Format: `scrypt$N$r$p$salt$key`, with a hex salt and key. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  const { N, r, p } = PASSWORD_COST;
  const key = await derive(password, salt, PASSWORD_COST);
  return `scrypt$${N}$${r}$${p}$${salt}$${key.toString('hex')}`;
}
export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  const parsed = parseHash(hash);
  if (!parsed) return false;
  const actual = await derive(password, parsed.salt, parsed.cost);
  const expected = Buffer.from(parsed.key, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
/** True when a stored hash uses an older format or cost and should be replaced after sign-in. */
export function needsRehash(hash: string): boolean {
  const cost = parseHash(hash)?.cost;
  return (
    !cost ||
    !hash.startsWith('scrypt$') ||
    cost.N !== PASSWORD_COST.N ||
    cost.r !== PASSWORD_COST.r ||
    cost.p !== PASSWORD_COST.p
  );
}
let unknownAccount: Promise<string> | undefined;
/** A real hash at the current cost, verified against when an email has no account. */
export function unknownAccountHash() {
  unknownAccount ??= hashPassword(randomBytes(32).toString('hex'));
  return unknownAccount;
}

export async function createSession(
  db: Database,
  userId: string,
  reply: FastifyReply,
  secure: boolean,
) {
  const token = randomBytes(32).toString('hex');
  await db.insert(sessions).values({
    tokenHash: tokenHash(token),
    userId,
    expiresAt: new Date(Date.now() + SESSION_SECONDS * 1000),
  });
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    secure,
    sameSite: 'lax',
    maxAge: SESSION_SECONDS,
  });
}
export async function authenticatedUser(db: Database, request: FastifyRequest) {
  const token = request.cookies[SESSION_COOKIE];
  if (!token || token.length !== 64) return undefined;
  const [result] = await db
    .select({ id: users.id, name: users.name, email: users.email, admin: users.isAdmin })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(
      and(
        eq(sessions.tokenHash, tokenHash(token)),
        gt(sessions.expiresAt, new Date()),
        // A disabled account's sessions stop working at once, even before they are deleted.
        isNull(users.disabledAt),
      ),
    );
  return result as Account | undefined;
}

/** Makes the accounts with these emails administrators (ADMIN_EMAILS, applied at startup). */
export async function grantAdministrators(db: Database, emails: string[]) {
  if (!emails.length) return 0;
  const result = await db
    .update(users)
    .set({ isAdmin: true })
    .where(and(inArray(users.email, emails), eq(users.isAdmin, false)));
  return result.rowCount ?? 0;
}
