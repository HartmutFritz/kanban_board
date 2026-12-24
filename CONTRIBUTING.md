# Contributing

Bug reports, ideas, and pull requests are welcome. For a larger change, please open an issue first, so we can agree on the direction before you spend time on it.

## Set up

You need Node.js 24 or later, npm, and Docker with Docker Compose. On NixOS, `nix-shell -p nodejs_24` provides Node.js.

```sh
npm ci
docker compose up -d --wait db
cp .env.example .env
npm run dev
```

Open <http://localhost:5173>. The API runs on port 3000 and applies database migrations when it starts. Offline reload and installation need the production build: `npm run build`, then `NODE_ENV=production PUBLIC_ORIGIN=http://localhost:3000 npm start`.

## Checks

CI runs these on every pull request:

```sh
npm run typecheck
npm run lint
npm run format:check   # npm run format fixes it
npm test
npm run test:e2e
npm run test:mobile
```

`npm test` skips the API tests unless `TEST_DATABASE_URL` is set. Use a separate database; the tests add accounts and boards and do not remove them:

```sh
docker compose exec -T db psql -U kanban -d postgres -c 'CREATE DATABASE kanban_test;'
TEST_DATABASE_URL=postgres://kanban:kanban@localhost:5432/kanban_test npm test
```

The browser tests build the app and run it on port 3000 against the database in `DATABASE_URL` (by default the development database). Install the browsers once with `npx playwright install chromium webkit`. Useful variables:

| Variable                              | Effect                                                       |
| ------------------------------------- | ------------------------------------------------------------ |
| `E2E_PORT`                            | Uses another port, for example while the app is running      |
| `E2E_PREBUILT=1`                      | Tests the existing build, so several runs can go in parallel |
| `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` | Uses an installed Chromium                                   |

## Guidelines

- Read [docs/architecture.md](docs/architecture.md) before changing synchronization. Every task change must keep working offline, be safe to retry, and never lose someone's edit.
- Installed apps update later than the server. Do not break requests from earlier versions.
- Add a test for a fixed bug or a new behavior.
- After changing `src/server/schema.ts`, run `npm run db:generate` and commit the generated SQL and metadata together.
- After changing the app icon, run `npm run icons` and commit the results.

By contributing, you agree that your work is licensed under the [AGPL-3.0](LICENSE).
