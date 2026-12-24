import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.js';

export function databaseConnectionString(
  environment: Record<string, string | undefined> = process.env,
) {
  if (environment.DATABASE_URL) return environment.DATABASE_URL;
  // node-postgres reads PGHOST/PGUSER/PGPASSWORD/etc. directly. This allows
  // arbitrary database passwords without embedding/escaping them in a URL.
  if (environment.PGHOST) return undefined;
  if (environment.NODE_ENV === 'production')
    throw new Error('DATABASE_URL or PGHOST is required in production.');
  return 'postgres://kanban:kanban@localhost:5432/kanban';
}

export function connectDatabase(url = databaseConnectionString()) {
  const pool = new pg.Pool({ connectionString: url, max: 10, connectionTimeoutMillis: 5_000 });
  pool.on('error', (error) => console.error('PostgreSQL pool error:', error.message));
  return { pool, db: drizzle(pool, { schema }) };
}
export type Database = ReturnType<typeof connectDatabase>['db'];
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
