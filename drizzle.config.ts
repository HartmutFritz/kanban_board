import { defineConfig } from 'drizzle-kit';
import { config } from 'dotenv';

config();
export default defineConfig({
  schema: './src/server/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.DATABASE_URL ?? 'postgres://kanban:kanban@localhost:5432/kanban',
  },
});
