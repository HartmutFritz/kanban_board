import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { buildApp } from './app.js';
import { grantAdministrators } from './auth.js';
import { connectDatabase } from './database.js';
import { loadServerConfig } from './config.js';
import { scheduleMaintenance } from './maintenance.js';

const config = loadServerConfig();
const { db, pool } = connectDatabase();
await migrate(db, { migrationsFolder: './drizzle' });
await grantAdministrators(db, config.adminEmails);
const app = await buildApp({
  db,
  logger: true,
  publicOrigin: config.publicOrigin,
  secureCookies: config.secureCookies,
  trustProxyHops: config.trustProxyHops,
  registration: config.registration,
  adminEmails: config.adminEmails,
  rateLimit: { api: 300, auth: config.authRateLimit },
  serveClient: config.serveClient,
});
const stopMaintenance = scheduleMaintenance(db, {
  receiptRetentionDays: config.receiptRetentionDays,
  log: app.log,
});
app.addHook('onClose', async () => {
  await stopMaintenance();
  await pool.end();
});
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    void app.close();
  });
await app.listen({ host: config.host, port: config.port });
