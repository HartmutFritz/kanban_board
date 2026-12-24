import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { connectDatabase } from './database.js';

const { db, pool } = connectDatabase();
try {
  await migrate(db, { migrationsFolder: './drizzle' });
  console.info('Database migrations applied.');
} finally {
  await pool.end();
}
