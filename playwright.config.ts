import { defineConfig } from '@playwright/test';

// The browser-test server needs its own port; override it when 3000 is in use,
// for example by a running `docker compose --profile app` deployment.
const port = Number(process.env.E2E_PORT ?? 3000);
const origin = `http://localhost:${port}`;

export default defineConfig({
  testDir: './tests/browser',
  fullyParallel: false,
  workers: 1,
  timeout: 45_000,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: origin,
    trace: 'retain-on-failure',
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
      : {},
  },
  webServer: {
    // E2E_PREBUILT=1 tests the existing build, so several runs can share one.
    command: process.env.E2E_PREBUILT ? 'npm start' : 'npm run build && npm start',
    url: `${origin}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      NODE_ENV: 'production',
      PORT: String(port),
      PUBLIC_ORIGIN: origin,
      // The suite registers more accounts per minute than the production default allows.
      AUTH_RATE_LIMIT: '100',
      DATABASE_URL: process.env.DATABASE_URL ?? 'postgres://kanban:kanban@localhost:5432/kanban',
    },
  },
});
