# Teamboard

**Offline-first, self-hosted kanban boards for small teams.** Every change works without a connection and synchronizes when the server is back.

[![CI](https://github.com/HartmutFritz/kanban_board/actions/workflows/ci.yml/badge.svg)](https://github.com/HartmutFritz/kanban_board/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)

![A board with four columns, labels, due dates, and assignees](docs/images/board.png)

<details>
<summary>Swimlanes per person, in dark mode</summary>

![The same board with one row per team member](docs/images/swimlanes-dark.png)

</details>

## Features

- **Works offline.** Open, edit, and move tasks without a connection, even after a reload. Edits to different fields merge; real conflicts are kept for you to review, never silently overwritten.
- **Live updates** between everyone on a board.
- **Boards for teams.** Several boards with their own members, invite links, custom columns, labels, due dates, and progress.
- **Two views.** A plain board, or one swimlane per person. Everyone chooses their own view and lane order.
- **Made for the keyboard.** Vim-style navigation, shortcuts you can change, undo and redo, and an optional Vim mode for text. Type `+name` in a title to assign a task.
- **Installable** on phones and desktops as a web app, with touch dragging and dark mode.
- **Easy to host.** One container and PostgreSQL. No external services, tracking, or CDN.

## Try it

You need Docker with Docker Compose.

```sh
git clone https://github.com/HartmutFritz/kanban_board.git
cd kanban_board
docker compose --profile app up -d --build
```

Open <http://localhost:3000>, create an account, and add your first board.

To run it for your team, follow the [self-hosting guide](docs/self-hosting.md). It covers HTTPS, configuration, administration, updates, and backups.

## Documentation

- [User guide](docs/user-guide.md): boards, shortcuts, Vim mode, offline use, installing the app
- [Self-hosting](docs/self-hosting.md): deployment and every setting
- [Architecture](docs/architecture.md): source layout and how synchronization works
- [Contributing](CONTRIBUTING.md): development setup and tests
- [Security policy](SECURITY.md): how to report a vulnerability

## Status

Teamboard is young (0.x) but usable every day. Known limits:

- The interface is in English only.
- The app sends no email. You share invite and password-reset links yourself, and email addresses are not verified.
- Accounts can be disabled, but not deleted.
- There is no single sign-on, and there are no attachments, comments, or custom fields.

## License

[GNU Affero General Public License v3.0](LICENSE). You may use, change, and share Teamboard, also commercially. If you let others use a modified version over a network, you must offer them its source code; the link for that is `SOURCE_URL` in `src/client/Settings.tsx`.
