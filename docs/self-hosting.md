# Self-hosting

Teamboard is one container (web app and API) and a PostgreSQL 17 database. Anything beyond localhost needs HTTPS: without it, browsers offer neither offline reload nor installation.

There are two Compose files:

- `compose.yaml`: development, and trying out the production build on localhost.
- `compose.homelab.yaml`: a deployment behind an HTTPS proxy. The database has no published port, and the application listens on the host's loopback address only.

## Deploy

```sh
cp .env.homelab.example .env.homelab
# Set PUBLIC_ORIGIN and POSTGRES_PASSWORD in .env.homelab.
docker compose --env-file .env.homelab -f compose.homelab.yaml up -d --build --wait
```

Then forward HTTPS to port 3000 on the host:

- **Tailscale** (private network, no open ports): `tailscale serve --bg 3000`. Set `PUBLIC_ORIGIN` to the `https://….ts.net` address it prints. Tailscale decides who can reach the server; people still sign in to Teamboard with their own account.
- **Another reverse proxy** (Caddy, nginx, Traefik) on the host: forward the whole domain to `127.0.0.1:3000` and set `PUBLIC_ORIGIN` to its exact origin, such as `https://board.example.com`. The proxy must not buffer `/api/events`, a long-lived event stream.

Set `TRUST_PROXY_HOPS` to the number of proxies in front of the application (usually `1`). Otherwise every request seems to come from the proxy, and all sign-in attempts share one rate limit.

## First steps

1. Open the site and register your own account.
2. Set `ADMIN_EMAILS` to its email address and run the deploy command again. **Settings → Administration** now lists every account.
3. When your team has registered, set `REGISTRATION=closed` and run it again. Newcomers can still join through an invite link from a board's **Team** settings.

Everyone can change their name, email, and password under **Settings → Name, email, and password**; changing the email or password requires the current password, and a new password signs out the account's other devices (which can also be done on its own). To administer the server, register your account, set `ADMIN_EMAILS` to its email, and restart; **Settings → Administration** then lists every account. Administrators can grant administrator access, disable accounts (which signs them out everywhere and blocks sign-in, keeping their boards and tasks), and create a password-reset link for someone who forgot their password. The link is valid once for 24 hours and signs out the account's other sessions. The app does not send email; share reset links yourself. Accounts cannot be deleted yet; disable them instead.

## Update

```sh
git pull
docker compose --env-file .env.homelab -f compose.homelab.yaml up -d --build --wait
```

Database migrations run at startup. Make a backup first; going back to an older version after a migration is not supported.

## Back up and restore

All server data is in PostgreSQL, in the `postgres-data` volume. `docker compose down` keeps the volume; `down --volumes` deletes it.

```sh
docker compose --env-file .env.homelab -f compose.homelab.yaml exec -T db pg_dump -U kanban -Fc kanban > teamboard.dump
```

Restore into an empty database with `pg_restore -U kanban -d kanban`. After restoring an older backup, let devices reconnect before making many new changes; see [architecture.md](architecture.md#restoring-a-backup).

## Configuration

| Variable                                                 | Contract                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_ORIGIN`                                          | Exact public origin, with HTTPS for the homelab deployment. An optional trailing slash is normalized. Paths, queries, credentials, and fragments are rejected. Required in production.                                                                                                                                                                                             |
| `REQUIRE_HTTPS`                                          | `true` in the homelab compose file. Rejects a plain-HTTP origin.                                                                                                                                                                                                                                                                                                                   |
| `TRUST_PROXY_HOPS`                                       | Number of explicitly trusted proxy hops, default 0; homelab default 1 for host Serve. Only meaningful when the backend is reachable through that proxy.                                                                                                                                                                                                                            |
| `REGISTRATION`                                           | `open` (default) or `closed`. Closed rejects new accounts unless they come with a board invitation link; existing accounts still sign in and owners can still add existing accounts to boards.                                                                                                                                                                                     |
| `ADMIN_EMAILS`                                           | Comma-separated emails of accounts made server administrators at startup (existing accounts only; administrators can also grant access in the app). Register the account before listing it: whoever registers a listed address first becomes administrator at the next restart.                                                                                                    |
| `AUTH_RATE_LIMIT`                                        | Sign-in and registration attempts per minute per client address, default 10. Raise it only while onboarding many people behind one address.                                                                                                                                                                                                                                        |
| `OPERATION_RETENTION_DAYS`                               | Days to keep operation receipts and deleted-task records, default 90; `0` keeps them forever. Receipts make a retried change safe; only a device that lost a response and then stayed offline longer than this can replay a change without one. A device offline for longer downloads its boards in full once. Expired sessions and old records are removed at startup and hourly. |
| `APP_PORT`                                               | Host loopback port published by the homelab compose file, default 3000. The application listens on port 3000 inside its container.                                                                                                                                                                                                                                                 |
| `POSTGRES_PASSWORD`                                      | Required by homelab Compose. Passed as a PostgreSQL password, not interpolated into a connection URL; special characters are supported.                                                                                                                                                                                                                                            |
| `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE` | Standard node-postgres connection settings supplied by homelab Compose.                                                                                                                                                                                                                                                                                                            |
| `DATABASE_URL`                                           | Alternative to PostgreSQL environment variables, primarily for development and tests. Takes precedence when supplied.                                                                                                                                                                                                                                                              |
| `COOKIE_SECURE`                                          | Derived from the public origin unless explicitly set. HTTPS origins cannot disable secure session cookies.                                                                                                                                                                                                                                                                         |

Signed-in API requests are limited to 300 per minute per account, so a team behind one proxy or office network does not share a budget. Sign-in and registration are limited per client address.

The application serves relative frontend/API URLs from a single origin. Cookies are HTTP-only and scoped to that origin. Mutation requests check the configured public origin. Forwarded headers never choose the public origin or determine whether cookies are secure.

`/api/health` is process liveness; `/api/ready` also checks PostgreSQL. Homelab container health checks use readiness. Database migrations run at application startup, and the process runs as the non-root Node user.

## Push notifications

- Browsers keep a server-sent event stream open at `/api/events` while the app is visible. It carries only hints (board IDs, revisions); data is fetched through the normal API.
- Tailscale Serve and most reverse proxies pass the stream through. The application sends `X-Accel-Buffering: no` for nginx. A proxy that buffers responses delays hints until polling picks the change up (within a minute).
- Hints travel through PostgreSQL `LISTEN/NOTIFY` on the channel `teamboard_events` after each commit, so several application instances can share one database. Each instance holds one database connection for listening.
- At most 10 streams per account; the server sends a keep-alive comment every 25 seconds, closes streams when their session signs out or expires, and disconnects browsers that cannot keep up.

## PWA and offline behavior

- Production builds include a root-scoped web app manifest, PNG and maskable icons, an Apple touch icon, and a precached service-worker application shell. No fonts or application assets depend on a CDN.
- Authenticated API responses are never stored in the service-worker HTTP cache. Downloaded boards and pending operations are account-scoped in IndexedDB.
- Previously opened boards can be edited and reloaded offline, including on mobile. Saved operations survive closing/reopening the app and are retried safely after the server becomes reachable.
- Synchronization resumes on network reconnection, page restoration, focus, and foreground visibility. Background execution is not required or assumed.
- Settings show the app-cache state, downloaded-board count, and browser storage protection. Users can request persistent storage; the browser decides whether to grant it. Installing a PWA and persistent storage do not make browser data immune to manual deletion or operating-system storage management.
- Updates are applied explicitly from Settings. Reloading uses the durable IndexedDB queue; a new worker is not activated automatically while a task form is being edited.

Each device must download the boards it needs while connected. Opening a new board, signing in, and server-backed administration require a connection. A server outage or disconnected Tailscale client does not delete local changes. The app retries when the server is reachable again.
