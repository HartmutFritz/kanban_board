# Architecture

One Node.js process serves the web app and the API. PostgreSQL is the source of truth; each browser keeps its own copy of the opened boards in IndexedDB and works from that copy.

## Stack

- **TypeScript** (strict), **React**, and **Vite** for the app; a service worker (vite-plugin-pwa) for the offline shell
- **Dexie / IndexedDB** for downloaded boards and the queue of unsent changes
- **dnd-kit** for dragging with mouse and touch; **CodeMirror** for the optional Vim mode, loaded on demand
- **Fastify**, **Drizzle**, and **PostgreSQL 17** on the server; **zod** validates every request
- **Vitest** and **Playwright** for tests

## Source layout

```text
src/shared/domain.ts   Contracts and rules used by both sides: schemas, operations, conflicts
src/server/app.ts      Server setup: security headers, rate limits, sessions, errors
src/server/routes/     API endpoints, one file per area
src/server/*.ts        Shared server logic: board data, accounts, events, maintenance, schema
src/client/App.tsx     Composes session, board list, preferences, and synchronization
src/client/sync.ts     Synchronization; store.ts holds the IndexedDB tables
src/client/Board.tsx   The board; BoardCell.tsx and TaskEditor.tsx are its main parts
drizzle/               Versioned database migrations
tests/                 Unit, sync, and API tests; browser/ and mobile/ are end-to-end
```

## Offline synchronization

1. Download a board while connected. Boards never opened on a device require a connection first.
2. Every task action is persisted as an operation in IndexedDB. The UI projects pending operations over the last server snapshot immediately.
3. The client synchronizes on local changes, whenever the app resumes (reconnection, becoming visible, focus, or returning from the back/forward cache), and every five seconds while visible. One shared scheduler (`src/client/resume.ts`) drives this and the other background work: the board list and account preferences every 30 seconds, and app-update checks on resume. The open board is synchronized first, then every other board with pending operations. A change made while a pass is running starts another pass immediately.
4. Changes are pushed: while the app is visible, it keeps a server-sent event stream (`/api/events`) open. When a board the account belongs to changes, its board list changes, or its preferences change on another device, the server sends a short hint (a board ID and revision, never content), and the app fetches the change set right away. Hints are sent only after the change is committed, through PostgreSQL notifications, so they also reach browsers connected to other server instances. While the stream is live, task polling slows to once a minute and board-list and preference polling to every five minutes, as a safety net. Hidden pages close the stream; after reconnecting, the app synchronizes once to catch up.
5. Queued operations are sent in batches of up to 100 (and about 256 KiB). The server locks the board row, checks membership, validates each operation in order, and commits all results and deduplication receipts in one transaction. Each operation still gets its own receipt, so one conflict does not affect the others.
6. Each field has a version identified by the operation that last changed it. Offline edits can reference earlier queued edits. Changes to different fields merge; competing changes to the same field require review.
7. The client stores the updated board and acknowledges the operations in a single IndexedDB transaction. A lost response is safe to retry with the same operation ID.
8. Boards are synchronized as change sets: the client sends its cached revision, and the server answers with only the tasks changed and the IDs of tasks deleted since then, plus the board name, columns, and members. Each task records the revision of its last change, and deleted tasks leave a short-lived deletion record. When a change set does not fit the cached board, or the deletion records it needs were already removed, the client downloads the full board instead.

Competing edits are retained in **saved changes**. The user can inspect their proposed values, explicitly apply them against the latest version, or dismiss them. Updates to deleted tasks are rejected and retained for reference; they never recreate the task. Deletes conflict if the task has changed.

An operation the server permanently refuses (for example, invalid data) is also moved to saved changes, so it never blocks the changes queued after it. When the server refuses a whole batch, the client resends its operations one at a time to find the one it cannot accept. If a board is no longer accessible, all of its queued changes are kept there and other boards continue to synchronize. Connection failures, expired sessions, rate limits, and server errors leave changes queued for the next attempt.

Task ordering uses fractional keys with a short random suffix, so two devices adding tasks to the same place while offline still get distinct positions. Task IDs remain the deterministic tie-breaker for equal keys in older data. Both board layouts use the same tasks, columns, and assignments. The task editor also provides status and assignee controls without dragging.

Snapshots and pending operations are account-scoped. Synchronization checks that the session still belongs to the account that queued the operation, including across tabs. Browser Web Locks coordinate synchronization across tabs where supported; server deduplication remains authoritative.

### Restoring a backup

If the server is restored from an older backup, its board revisions are lower than the ones devices have cached. The server marks its reply as a reset, and the device replaces its cached board; queued changes are then applied to the restored board or kept for review. A device that already synchronized past the restored revision is detected only while its cached revision is higher than the server's, so after a restore, let devices reconnect before making many new changes.

## Compatibility

Installed apps update later than the server, so the API keeps accepting requests from earlier app versions. Comments in the code mark these places.
