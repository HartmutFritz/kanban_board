import { describe, expect, it } from 'vitest';
import { loadServerConfig, normalizePublicOrigin } from '../src/server/config';
import { databaseConnectionString } from '../src/server/database';

describe('homelab deployment configuration', () => {
  it('uses the external HTTPS origin and explicitly trusts one proxy hop', () => {
    expect(
      loadServerConfig({
        NODE_ENV: 'production',
        PUBLIC_ORIGIN: 'https://Homelab.Example-Tailnet.ts.net/',
        REQUIRE_HTTPS: 'true',
        TRUST_PROXY_HOPS: '1',
      }),
    ).toMatchObject({
      publicOrigin: 'https://homelab.example-tailnet.ts.net',
      secureCookies: true,
      trustProxyHops: 1,
      port: 3000,
      serveClient: true,
    });
  });
  it('rejects missing or insecure remote production origins and insecure HTTPS cookies', () => {
    expect(() => loadServerConfig({ NODE_ENV: 'production' })).toThrow('PUBLIC_ORIGIN');
    expect(() =>
      loadServerConfig({ NODE_ENV: 'production', PUBLIC_ORIGIN: 'http://homelab.example.ts.net' }),
    ).toThrow('HTTPS');
    expect(() =>
      loadServerConfig({ PUBLIC_ORIGIN: 'https://homelab.example.ts.net', COOKIE_SECURE: 'false' }),
    ).toThrow('secure session cookies');
    expect(() =>
      loadServerConfig({ PUBLIC_ORIGIN: 'http://localhost:3000', REQUIRE_HTTPS: 'true' }),
    ).toThrow('HTTPS');
  });
  it('rejects paths, credentials, queries, and non-HTTP origins', () => {
    for (const value of [
      'https://example.com/board',
      'https://user:password@example.com',
      'https://example.com?query=yes',
      'https://example.com#board',
      'file:///tmp/board',
      'not a URL',
    ]) {
      expect(() => normalizePublicOrigin(value)).toThrow('PUBLIC_ORIGIN');
    }
  });
  it('keeps localhost development available and validates explicit environment values', () => {
    expect(loadServerConfig({})).toMatchObject({
      publicOrigin: 'http://localhost:5173',
      trustProxyHops: 0,
      secureCookies: false,
    });
    expect(
      loadServerConfig({ NODE_ENV: 'production', PUBLIC_ORIGIN: 'http://localhost:3000' })
        .secureCookies,
    ).toBe(false);
    expect(() => loadServerConfig({ TRUST_PROXY_HOPS: 'true' })).toThrow();
    expect(() => loadServerConfig({ COOKIE_SECURE: 'no' })).toThrow();
    expect(() => loadServerConfig({ PORT: '70000' })).toThrow();
  });
  it('keeps registration open by default and lets operators close it', () => {
    expect(loadServerConfig({}).registration).toBe('open');
    expect(loadServerConfig({ REGISTRATION: 'closed' }).registration).toBe('closed');
    expect(() => loadServerConfig({ REGISTRATION: 'invite-only' })).toThrow();
  });
  it('limits sign-in attempts to 10 per minute unless configured otherwise', () => {
    expect(loadServerConfig({}).authRateLimit).toBe(10);
    expect(loadServerConfig({ AUTH_RATE_LIMIT: '30' }).authRateLimit).toBe(30);
    expect(() => loadServerConfig({ AUTH_RATE_LIMIT: '0' })).toThrow();
  });
  it('reads administrator emails as a normalized list', () => {
    expect(loadServerConfig({}).adminEmails).toEqual([]);
    expect(
      loadServerConfig({ ADMIN_EMAILS: ' Admin@Example.com, ops@example.com ,' }).adminEmails,
    ).toEqual(['admin@example.com', 'ops@example.com']);
    expect(() => loadServerConfig({ ADMIN_EMAILS: 'not-an-email' })).toThrow();
  });
  it('keeps operation receipts for 90 days unless configured otherwise', () => {
    expect(loadServerConfig({}).receiptRetentionDays).toBe(90);
    expect(loadServerConfig({ OPERATION_RETENTION_DAYS: '0' }).receiptRetentionDays).toBe(0);
    expect(() => loadServerConfig({ OPERATION_RETENTION_DAYS: '-1' })).toThrow();
    expect(() => loadServerConfig({ OPERATION_RETENTION_DAYS: 'forever' })).toThrow();
  });
  it('supports PostgreSQL environment variables without placing passwords in URLs', () => {
    expect(
      databaseConnectionString({
        NODE_ENV: 'production',
        PGHOST: 'db',
        PGPASSWORD: 'spaces / @ : # $ are valid',
      }),
    ).toBeUndefined();
    expect(
      databaseConnectionString({ DATABASE_URL: 'postgres://example/db', PGHOST: 'ignored' }),
    ).toBe('postgres://example/db');
    expect(() => databaseConnectionString({ NODE_ENV: 'production' })).toThrow(
      'DATABASE_URL or PGHOST',
    );
  });
});
