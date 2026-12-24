import { z } from 'zod';

const booleanSetting = z.enum(['true', 'false']).transform((value) => value === 'true');
const environmentSchema = z.object({
  NODE_ENV: z.string().optional(),
  PUBLIC_ORIGIN: z.string().trim().min(1).optional(),
  COOKIE_SECURE: booleanSetting.optional(),
  REQUIRE_HTTPS: booleanSetting.default(false),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  REGISTRATION: z.enum(['open', 'closed']).default('open'),
  // Comma-separated emails of accounts that become server administrators at startup.
  ADMIN_EMAILS: z
    .string()
    .default('')
    .transform((value) =>
      value
        .split(',')
        .map((email) => email.trim().toLowerCase())
        .filter(Boolean),
    )
    .pipe(z.array(z.email())),
  // Sign-in and registration attempts per minute per client address.
  AUTH_RATE_LIMIT: z.coerce.number().int().min(1).max(10_000).default(10),
  OPERATION_RETENTION_DAYS: z.coerce.number().int().min(0).max(3650).default(90),
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
});

export function normalizePublicOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('PUBLIC_ORIGIN must be a complete HTTP or HTTPS origin.');
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error('PUBLIC_ORIGIN must contain only the scheme, hostname, and optional port.');
  }
  return url.origin;
}

export function loadServerConfig(environment: Record<string, string | undefined> = process.env) {
  const input = environmentSchema.parse(environment);
  const production = input.NODE_ENV === 'production';
  if (production && !input.PUBLIC_ORIGIN)
    throw new Error('PUBLIC_ORIGIN is required in production.');
  const publicOrigin = normalizePublicOrigin(input.PUBLIC_ORIGIN ?? 'http://localhost:5173');
  const origin = new URL(publicOrigin);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
  if ((input.REQUIRE_HTTPS || (production && !loopback)) && origin.protocol !== 'https:') {
    throw new Error('This deployment requires an HTTPS PUBLIC_ORIGIN.');
  }
  if (origin.protocol === 'https:' && input.COOKIE_SECURE === false) {
    throw new Error('HTTPS deployments require secure session cookies.');
  }
  return {
    publicOrigin,
    secureCookies: input.COOKIE_SECURE ?? origin.protocol === 'https:',
    trustProxyHops: input.TRUST_PROXY_HOPS,
    registration: input.REGISTRATION,
    receiptRetentionDays: input.OPERATION_RETENTION_DAYS,
    authRateLimit: input.AUTH_RATE_LIMIT,
    adminEmails: input.ADMIN_EMAILS,
    host: input.HOST,
    port: input.PORT,
    serveClient: production,
  };
}
