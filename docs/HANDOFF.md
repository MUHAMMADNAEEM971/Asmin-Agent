# Handoff: Asmin Admin Task Manager

_Last updated: 2026-12-19 · Branch: `claude/admin-task-manager-prd` · Last commit before this note: `9dd8f2e`_

This file is the project memory. Read it first when picking the work up again.

## 1. What this is
Asmin is a secure admin task-management web app for a software company's admin team (IT, HR, office, finance). It works on laptops and phones and can be installed on a phone's home screen like an app.

- Product requirements document (PRD): `docs/PRD-Admin-Task-Manager.md`
- QA results: `docs/QA-REPORT.md`
- Screenshots: `docs/screenshots/`

## 2. What the user asked for (requirements to keep)
1. An advanced but **easy for beginners** UI/UX, with a **2-colour theme**: Indigo `#4338ca` and Amber `#f59e0b` (plus neutral greys; dark mode uses the same two colours).
2. **No data loss and no history loss.**
3. Works on **laptop and mobile**, like other apps.
4. Every task scenario has its own real, working feature. "No copy paste" was read as "no placeholder or copied features". **Not confirmed with the user.** They may have meant blocking copy and paste in the app.
5. A QA engineer's mindset: test every **positive and reverse (negative) scenario** with **real Playwright tests on every device**.

## 3. Stack and layout
- Node.js 22.13+, Express 4, **built-in `node:sqlite`** (no native modules). WAL journal, `synchronous=FULL`.
- Front end: plain ES modules, no framework, no build step. A strict Content Security Policy is in place: **never use inline `style=""` attributes or inline scripts**; the `h()` helper sets styles through `el.style.cssText`.

```
server/app.js        all API routes, session/CSRF middleware, error handler
server/db.js         schema + append-only triggers (audit_log, task_history)
server/tasks.js      validation, permissions (canEdit/canDelete), history, recurrence, csvCell
server/security.js   scrypt hashing, password policy, headers, rate limiter
server/templates.js  onboarding / offboarding / it_monthly / purchase
public/js/main.js    boot + hash router (#/path?task=ID opens the task panel)
public/js/shell.js   sidebar, bottom nav, + button, quick add, theme, shortcuts
public/js/editor.js  task panel: drafts, unsaved guard, conflict dialog, history/restore
public/js/quickadd.js natural-language parser (pure; unit-tested)
public/js/views/*    home, tasks, board, calendar, templates, trash, users, audit, settings, auth
tests/unit/          node:test suite
tests/e2e/           Playwright specs; test-server.mjs starts a fresh DB on port 4173
```

## 4. Commands

```bash
npm install
```

```bash
npm start
```

```bash
npm run test:unit
```

```bash
npm run test:e2e
```

- `npm start` serves http://127.0.0.1:3000. Environment variables: PORT, HOST, DB_PATH, COOKIE_SECURE=1, TRUST_PROXY=1.
- `npm run test:unit` runs 12 tests.
- `npm run test:e2e` runs the Playwright suite (~2 min) on 6 device profiles.

- On the first visit (empty database) the app shows a **Setup** screen that creates the first admin. After that there is no public sign-up; admins add people.
- The test run writes every task-changing request to `test-data/writes.log`. That log helped find a hard-to-reproduce bug.

## 5. Key design decisions (do not undo without a reason)
- **Optimistic locking:** every task update (PATCH) must send `version`. A mismatch returns **409** with `{conflict, current}`, and the UI offers "Keep mine" (re-sends only the changed fields) or "Use theirs".
- **History and audit are append-only.** SQLite triggers block UPDATE and DELETE on them. A permanent delete stores a `purged` snapshot in history first.
- **Soft delete only for normal users:** tasks go to the Trash. A permanent delete is admin-only and needs the exact task title typed.
- **Drafts** live in localStorage under the key `asmin:<userId>:draft:<taskId|new>`, saved 250 ms after typing stops. Comment drafts use `comment:<id>`.
- **CSRF protection:** JSON-only requests, a same-origin check, and an `X-CSRF-Token` header for any logged-in change. `/auth/login` and `/setup` don't need the token, because they start a new session.
- **Sessions:** 2 h idle / 12 h absolute. Deactivating a user, changing their role or resetting their password deletes all of their sessions.
- **Lockout:** after 5 failed sign-ins the account locks for 15 minutes. A password reset unlocks it.
- **Password policy:** at least 10 characters, letters and numbers, not a common password, and must not contain the email name. Test passwords must follow this rule; an earlier test failure came from breaking it.
- **Recurring tasks** create the next task exactly once (`spawned_next_id`).
- **Phones** (screens 900 px wide or less) get the bottom nav + **+** button. Laptops get the sidebar + quick-add bar.

## 6. QA status
- Last two full runs: **379 passed, 0 failed, 84 skipped on purpose** (API-only checks run on one device only; laptop-only and phone-only checks are skipped on the other devices).
- Device profiles: Desktop 1440, Laptop 1280, iPad gen 7, Pixel 7, iPhone 14, iPhone SE (320 px).
- **Only Chromium** exists in the build environment. iOS sizes are emulated on Chromium, and real WebKit and Firefox have **not** been run.
- 10 defects were found and fixed; see the QA report. The most important was the new-task title box grabbing focus after every redraw, which caused early saves.

### Test-writing gotchas
- `browser.newContext()` inherits the file's `test.use({ storageState })`. Use the `ANON` helper for a signed-out window.
- The test database is shared by parallel workers. Always use unique titles (`uid()`), and never act on "the first card".
- Run axe colour-contrast checks only after waiting ~300 ms when the theme switches, so colour transitions have finished.

## 7. Open items / next steps
- [ ] Confirm with the user what "no copy paste" meant.
- [ ] Open a pull request into `main` (the user hasn't decided yet).
- [ ] From the PRD, not built yet: SSO (SAML/OIDC), SCIM, two-factor login (TOTP/passkeys), email/Slack notifications, file attachments, approvals and SLA timers, automation rules, custom fields, an IP allowlist, an audit log export and retention screen.
- [ ] Offline editing with a sync queue (today drafts are kept locally and saving needs the network).
- [ ] Add WebKit/Firefox projects when the browsers are available (`npx playwright install webkit firefox`).
- [x] Hosting target chosen: **Hostinger Web App from GitHub**. Guide: `docs/DEPLOY-HOSTINGER.md`. The same-origin check compares host only (not scheme), so it works behind an HTTPS proxy. `PORT` may be a number or a socket path.
- [ ] Confirm on Hostinger that the SQLite file at `DB_PATH` survives a redeploy (not yet verified).
- [ ] Optional: a Dockerfile for other hosts.

## 8. Branches
- `claude/admin-task-manager-prd`: all current work (PRD + app + tests + docs).
- `claude/ecstatic-wright-fkovf1`: older branch with only the PRD commit.
- Deploy repo for Hostinger: `MUHAMMADNAEEM971/admin-app` (private), branch `main` = this branch. Push updates to both: `git push origin claude/admin-task-manager-prd` and `git push hostinger claude/admin-task-manager-prd:main`.
