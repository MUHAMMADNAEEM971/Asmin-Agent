# Asmin: Admin Task Manager

A secure, easy-to-use web app where company admins (IT, HR, office, finance) plan, assign and track their work. It works on laptops and phones, and can be installed on a phone's home screen like an app.

Theme: two brand colours, **Indigo** `#4338ca` for actions and trust, and **Amber** `#f59e0b` for things that need attention. Light and dark mode are included.

| Laptop | Phone |
|---|---|
| ![Home](docs/screenshots/desktop-home.png) | ![Phone home](docs/screenshots/mobile-home.png) |
| ![Board](docs/screenshots/desktop-board.png) | ![Quick add](docs/screenshots/mobile-quick-add.png) |

More screenshots are in [`docs/screenshots`](docs/screenshots). The full QA results are in [`docs/QA-REPORT.md`](docs/QA-REPORT.md).

## Run it

You need Node.js 22.13 or newer. There's no separate database to install, because SQLite is built into Node.

```bash
npm install
```

```bash
npm start
```

Open http://127.0.0.1:3000. On the first visit you create the admin account, and after that the admin adds everyone else under **People**.

Settings (environment variables): `PORT` (default 3000), `HOST` (default 127.0.0.1, or 0.0.0.0 when the host sets `PORT`), `DB_PATH` (default `data/asmin.db`; `~/` means the home folder, relative paths start at the app folder), `COOKIE_SECURE=1` when running behind HTTPS, `TRUST_PROXY=1` when running behind a reverse proxy, `APP_ORIGIN` for a custom domain if saves are blocked.

**Put it live on Hostinger (Web App from GitHub):** see [docs/DEPLOY-HOSTINGER.md](docs/DEPLOY-HOSTINGER.md).

## Features

**Easy for beginners**
- Quick add in plain language: `Pay internet bill friday !high #finance @sara every month`. The app picks out the date, priority, category or label, person and repeat, and shows them as tags while you type.
- A welcome card with three first steps, helpful empty screens, and plain-language error messages.
- On phones: a bottom navigation bar, a large **+** button, full-screen panels and big tap targets.
- Keyboard shortcuts on laptops: `N` new task, `/` search, `G` then `H`/`T`/`B`/`C` to switch pages, `Ctrl+S` save, `?` help.

**Task management**
- List, Board (drag and drop, or the ⋯ menu on phones) and Calendar views.
- Status, priority, category, due date, assignee, labels, description, checklist with progress, comments.
- Repeating tasks (daily, weekly, monthly). The next task is created exactly once.
- Search, filters and sorting. Your filters are remembered.
- Templates: employee onboarding, employee offboarding, monthly IT health check, purchase request.
- Dashboard: my overdue tasks, due today, my open tasks, done this week.
- Export to CSV (opens in Excel) and a full JSON backup.

**No data loss, no history loss**
- Drafts save on the device as you type. A reload, browser crash or expired session doesn't lose your typing.
- Closing a panel or changing page with unsaved changes asks you to **Save**, **Discard** or **Keep editing**.
- If two people edit the same task, the second save is stopped and shows a choice: keep your changes or use theirs. Nothing is overwritten silently.
- **Undo** appears after completing, moving, editing and deleting tasks.
- Deleting moves a task to the **Trash**, where it can be restored. Only an admin can delete permanently, by typing the task's title to confirm, and a snapshot is still kept.
- Every change is recorded in the task's **History**, and any change can be undone from there with **Restore this version**.
- History and the audit log are append-only: database rules block edits and deletes, even from an admin.

**Security**
- Roles: Admin, Manager and Member, checked on the server for every request.
- Passwords are hashed with scrypt. They must be at least 10 characters with letters and numbers, can't be a common password, and can't contain the email name.
- The account locks for 15 minutes after 5 failed sign-ins. Sign-in attempts are also rate-limited, and the error message never reveals whether an email exists.
- The session cookie is HttpOnly and SameSite=Strict. Sessions end after 2 hours idle or 12 hours total. Deactivating a user, changing their role or resetting their password signs them out everywhere.
- Protection against cross-site request forgery: a security token, JSON-only requests and a same-origin check.
- Strict Content Security Policy and other security headers. Everything a user types is displayed as plain text, so it can never run as code.
- An audit log records sign-ins, failed attempts, lockouts, admin actions, refused access and exports.
- CSV export blocks spreadsheet formula injection.

## Tests

```bash
npm run test:unit
```

```bash
npm run test:e2e
```

The end-to-end tests are real browser tests (Playwright). Each run starts a fresh server with an empty database and covers 6 device profiles: Desktop 1440, Laptop 1280, iPad, Pixel 7, iPhone 14 and iPhone SE.

## Project layout

```
server/        Express API, SQLite (node:sqlite), security, task rules, templates
public/        Front end (plain ES modules, no build step)
  js/views/    Home, Tasks, Board, Calendar, Templates, Trash, People, Audit, Settings, Sign-in
tests/unit/    Parser, recurrence, validation, password, append-only and restart tests
tests/e2e/     Playwright scenarios (positive + negative) on every device
docs/          Product requirements document, QA report, screenshots
```
