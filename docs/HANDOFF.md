# Handoff: Opsly (formerly Asmin) Admin Task Manager

_Last updated: 2026-12-23 · Branch: `claude/admin-task-manager-prd` · Opsly release 6 (new Home, stay signed in, update bar, install)_

This file is the project memory. Read it first when picking the work up again.

## 1. What this is
Opsly (renamed from Asmin; the user chose the name) is a secure admin task-management web app for a software company's admin team (IT, HR, office, finance). It works on laptops and phones and can be installed on a phone's home screen like an app.

- Product requirements document (PRD): `docs/PRD-Admin-Task-Manager.md`
- QA results: `docs/QA-REPORT.md`
- Screenshots: `docs/screenshots/`

## 2. What the user asked for (requirements to keep)
1. An advanced but **easy for beginners** UI/UX, with a **2-colour theme**: Electric blue `#2432dd` and Lime `#abfb4e` (plus neutral greys; dark mode uses the same two colours). Changed from Indigo + Amber on 2026-12-22 at the owner's request, to match a blue-and-lime reference.
2. **No data loss and no history loss.**
3. Works on **laptop and mobile**, like other apps.
4. Every task scenario has its own real, working feature. "No copy paste" was read as "no placeholder or copied features". **Not confirmed with the user.** They may have meant blocking copy and paste in the app.
5. A QA engineer's mindset: test every **positive and reverse (negative) scenario** with **real Playwright tests on every device**.
6. (Opsly release) One-word brand **Opsly**; a more visual calendar; no password error when adding members; import from TXT/PDF/Excel/CSV and more, for every field; export in all common formats; advanced, easy templates; explain the Board; more real-world features; a more precise task form with more dropdowns and custom values **without breaking the layout**.
7. (Release 2, user picked all four) **Two-step sign-in**, **file attachments**, **approvals + due-time rules** (built as "time limits"), **audit log export + reports**.
8. (Release 3) "Add all my office expenses": the user sent their petty cash Excel (6 monthly cash-book tables: office + lunch, Oct–Dec 2026) and chose a **new Expenses section**. They also wanted the **monthly grocery list** and **network bills list** brought in; these went in as monthly tasks via a task-import file (not committed). **The user's file is private office data: never commit it or use it in screenshots.** The user uploads it on the live site themselves.
9. (Release 4) **Forgot password**: a person resets their own password with a link sent to the email the admin added for them. **View-only Expenses**: the admin can let a person see the expense sheet without editing it.
11. (Release 6) "Update shows login again", "show changes with a refresh", "make it a mobile app", "too many obstacles on the dashboard; beginner friendly but advanced; no explainers".
10. (Release 5) "Sign up" on the sign-in page: built as **Request access** (the user agreed: open sign-up would let strangers see company data). The person sends name, email and a note; the admin approves (choosing role and Expenses access) or rejects on the People page. Nothing is visible until approved.

## 3. Stack and layout
- Node.js 22.13+, Express 4, **built-in `node:sqlite`** (no native modules). WAL journal, `synchronous=FULL`.
- Front end: plain ES modules, no framework, no build step. A strict Content Security Policy is in place: **never use inline `style=""` attributes or inline scripts**; the `h()` helper sets styles through `el.style.cssText`.

```
server/app.js        all API routes, session/CSRF middleware, error handler
server/db.js         schema + append-only triggers (audit_log, task_history)
server/tasks.js      validation, permissions (canEdit/canDelete), history, recurrence, csvCell
server/security.js   scrypt hashing, password policy, headers, rate limiter
server/templates.js  17 built-in templates in 5 groups (custom ones live in the custom_templates table)
server/importer.js   file parsing (csv/tsv/xlsx/json/txt/md/ics/docx/pdf), header guessing, row normalising
server/exporter.js   8 export formats (csv/xlsx/pdf/docx/json/ics/md/txt); PDF embeds opsly-tasks.json for exact re-import
server/xlsx.js       small xlsx reader/writer on jszip (exceljs was dropped for security advisories)
server/totp.js       authenticator codes (RFC 6238 on node:crypto), backup codes, otpauth link, QR as SVG
server/routes/twofa.js        sign-in step 2, setup/enable/disable, backup codes, admin reset, org "require" setting
server/routes/attachments.js  task files: upload (base64 JSON), content check, download, soft delete/restore
server/routes/approvals.js    approval requests, decide, cancel, inbox
server/routes/reports.js      reports JSON + CSV/XLSX, audit log export
server/routes/passwordReset.js  forgot password: one-time emailed link (hash stored, 30 min, single use), reset, check
server/mailer.js     SMTP mailer from SMTP_* env (nodemailer), reset/changed email texts
server/routes/accessRequests.js  Request access: public request, admin list/reject/on-off; approveInTx() used by POST /api/users (access_request_id)
server/routes/system.js  GET /api/version (build id = hash of public/), GET /api/system/storage (admin), recordBoot() start counter
server/app.js static: "/" and "/index.html" are rendered with /b/<build>/ asset URLs (no-cache page, immutable assets) because Hostinger caches /js and /css for 7 days
public/js/appUpdates.js  checks /api/version on focus/visibility/5 min; "new version" bar; reloads on next page change when nothing is being edited
public/js/install.js  beforeinstallprompt capture; Settings "Install the app"
server/access.js     expenseAccess(user): admin edit; users.expense_access or role default (manager edit, member none)
server/routes/expenses.js     funds, expenses CRUD + history, receipts, cash-book import (preview/commit), export
server/cashbook.js   petty cash reader: finds side-by-side tables, balance check, category guess, import plan (pure; unit-tested)
public/js/main.js    boot + hash router (#/path?task=ID opens the task panel)
public/js/shell.js   sidebar, bottom nav, + button, quick add, theme, shortcuts
public/js/editor.js  task panel: drafts, unsaved guard, conflict dialog, history/restore
public/js/quickadd.js natural-language parser (pure; unit-tested)
public/js/views/*    home, tasks, board, calendar, templates, import, expenses, reports, trash, users, audit, settings, auth
public/js/charts.js  shared SVG charts (grouped bars, horizontal bars, table view, tooltip) used by Reports and Expenses
public/js/twofa.js   sign-in code step, setup wizard, backup codes view
public/js/attachments.js  "Files" tab of the task panel
public/js/notifications.js  bell: reminders + activity (polls every 60 s)
public/js/password.js       password generator + live rule checklist (mirrors the server policy)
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
- `npm run test:unit` runs 65 tests.
- `npm run test:e2e` runs the Playwright suite (~2 min) on 6 device profiles.

- On the first visit (empty database) the app shows a **Setup** screen that creates the first admin. After that there is no public sign-up; admins add people.
- The test run writes every task-changing request to `test-data/writes.log`. That log helped find a hard-to-reproduce bug.

## 5. Key design decisions (do not undo without a reason)
- **Optimistic locking:** every task update (PATCH) must send `version`. A mismatch returns **409** with `{conflict, current}`, and the UI offers "Keep mine" (re-sends only the changed fields) or "Use theirs".
- **History and audit are append-only.** SQLite triggers block UPDATE and DELETE on them. A permanent delete stores a `purged` snapshot in history first.
- **Soft delete only for normal users:** tasks go to the Trash. A permanent delete is admin-only and needs the exact task title typed.
- **Drafts** live in localStorage under the key `opsly:<userId>:draft:<taskId|new>` (old `asmin:` keys are migrated on load by theme.js), saved 250 ms after typing stops. Comment drafts use `comment:<id>`.
- **CSRF protection:** JSON-only requests, a same-origin check, and an `X-CSRF-Token` header for any logged-in change. `/auth/login` and `/setup` don't need the token, because they start a new session.
- **Sessions:** 2 h idle / 12 h absolute. Deactivating a user, changing their role or resetting their password deletes all of their sessions.
- **Lockout:** after 5 failed sign-ins the account locks for 15 minutes. A password reset unlocks it.
- **Password policy:** at least 10 characters, letters and numbers, not a common password, and must not contain the email name. Test passwords must follow this rule; an earlier test failure came from breaking it.
- **Recurring tasks** create the next task exactly once (`spawned_next_id`).
- **Schema v2** (`PRAGMA user_version=2`): the tasks table is rebuilt in one transaction with new columns (start_date, due_time, reminder, estimate/spent minutes, department, location, blocked_by). A `VACUUM INTO <db>.before-v2-<ts>.bak` backup is made first when tasks exist.
- **Custom lists** (`options` table): category/department/location. Anyone can add; admins/managers rename or hide (archived). Hidden items stay on old tasks.
- **Task rules** (`checkTaskRules`): start ≤ due, a time needs a date, no dependency cycles, a blocked task can't be marked done.
- **Import** is three steps (parse → preview → commit). Parsed files wait in memory per user for 30 minutes. Commit is one transaction and uses the same validation as the editor. Limits: 10 MB, 2,000 rows, 60 MB unzipped.
- **Bulk** (`POST /api/tasks/bulk`): up to 500 items, each with its `version`; stale ones are skipped and reported.
- **Schema v3** (`PRAGMA user_version=3`): only adds columns (users: totp_*, backup_codes; tasks: sla_start_minutes, sla_done_minutes, started_at) and tables (settings, attachments, approvals). A `VACUUM INTO <db>.before-v3-<ts>.bak` copy is made first when tasks exist.
- **Two-step sign-in:** password OK → a 5-minute in-memory "ticket" → `POST /api/auth/2fa` with a 6-digit code or a backup code → session. Codes allow ±30 s drift; a used time step is remembered (`totp_last_step`), so a code can't be replayed. Wrong codes count towards the same 5-try lockout. Backup codes: 10, stored as sha256 hashes, each works once. Turning it on signs out other devices. Admin reset is on the People page. The org rule (`settings.require_2fa`: off / privileged / everyone) blocks every API call except setup for people who must set it up; an admin must turn on their own 2FA before requiring it.
- **Files:** stored on disk in an `attachments/` folder **next to the database** (on Hostinger: `~/asmin-data/attachments`), under random names; rows in `attachments`. Allowed types are checked by extension **and** content (magic bytes / valid UTF-8); 10 MB each, 50 per task. Downloads are sent with a sandbox CSP and `attachment` disposition (images and PDFs may be shown inline). Removing is a soft delete with Undo and "Show removed files". Adding a file doesn't change the task `version`, so it never causes an edit conflict.
- **Approvals:** one pending request per task; the approver must be an active manager/admin and not the requester; a rejection needs a reason; an admin can decide for an absent approver. **A task can't be marked done while an approval is pending** (`checkTaskRules`, so it also covers bulk edits, board drags and revert).
- **Time limits:** "Start within" / "Finish within" count real hours from creation. `started_at` is set the first time the status leaves To do. `slaInfo()` gives ok / warn (last 25%) / late / met / missed. Filter `flag=late` in the task list.
- **Reports** (managers + admins): `GET /api/reports?days=7..365`. Charts are SVG built with the DOM at the card's real width; chart colours are `--chart-1/2` (light: #2432dd/#5f9e14; dark: #6f78f5/#70aa28, checked for colour-blind separation). Every chart has a "Show as table" view.
- **Expenses** (managers + admins only; members get 403 and no nav entry). Schema **v4** adds `cash_funds`, `expenses`, `expense_history` (append-only triggers) and `expense_receipts`; backup `before-v4-<ts>.bak` first. Money is stored as **integer paisa** (`amount > 0`, `kind` = expense/received); the UI shows whole rupees "Rs 1,234". Edits need `version` (409 on mismatch), deletes are soft with Undo and a "Removed entries" list. Balance = received − spent per fund, shown with a running balance per row.
  - **Import** reads cash-book sheets as they are: headings Date / Details / Quantity / Expense / Cash Received / Balance (synonyms allowed), several tables side by side, title from the row above. "Balance" rows are openings, not money. Total rows, undated rows ("Need budget" plans) and rows with both columns are skipped and listed. The running balance is re-checked against the sheet. Re-importing adds nothing (duplicates matched as a multiset per fund on date+kind+amount+details). If a table's opening balance doesn't match Opsly, one "Opening balance adjustment" entry is added.
  - Receipts: images/PDF, 10 per entry, stored in `attachments/receipts/` next to the DB, same content checks as task files.
  - Export: CSV, Excel and PDF (`server/expensePdf.js`: summary per fund with opening/closing balance for the chosen period, spent by category, entries). PDF footers must set `doc.page.margins.bottom = 0` first, or pdfkit adds a blank page per footer.
  - Categories are fixed (`EXPENSE_CATEGORIES` in cashbook.js) and guessed from the details on import.
  - Chart colours reuse `--chart-1/2`. The round **+** button is hidden on the Expenses page (it adds tasks).
- **Forgot password** (schema v5 table `password_resets`): `POST /api/auth/forgot` always answers the same for known, unknown and deactivated emails (the email is sent in the background); token = 32 random bytes, only its SHA-256 is stored, 30 min, single use (claimed with `UPDATE … WHERE used_at IS NULL`), a new request cancels older links, max 3 emails per person per hour plus a per-IP limit (`resetRateLimit`). Reset: password policy, clears lockout, deletes all sessions, emails "password changed", audited. 2FA stays on. The link is `#/reset?token=…` (after `#`, so the token never reaches server logs); origin from `APP_ORIGIN`, else the request host. No SMTP → 503 "ask your admin". The e2e server uses an in-memory mailer readable at `/__test/mail?to=`.
- **Home** (`views/home.js`): PRD R1 "My work". Summary (Overdue, Due today, Next 7 days, Done this week), tabs "Assigned to me" / "Created by me" (`/tasks?creator=me`: created by me, assigned to someone else or nobody), sections Overdue/Today/Next 7 days open and Later/No date folded (remembered per device), 5 rows then "Show more", compact two-line rows. Side: approvals (moved to the top in one-column layouts), a self-ticking "Get set up" list (first task, teammate, 2-step, install; hideable), Team card for managers. Fetches up to 200 open rows; counts come from `/api/stats` and stay exact. Explainer boxes and how-to subtitles were removed app-wide.
- **Storage (fixed 2026-12-31)**: the database is always at `~/asmin-data/asmin.db` (or `DB_PATH`); before, it depended on `PORT`, which Hostinger's LiteSpeed runner does not set, so deploys reset the data and showed "Set up Opsly". `server/storage.js` rescues the newest real database from app/build folders when the safe one has no accounts, takes a daily backup (14 kept) and powers the admin "Download full database backup". `/api/version` exposes a public `data.id` that must not change across deploys. Live check on 2026-12-31: setup page gone after the fix, data id `dd850a890545`.
- **Sessions** (schema v7 `sessions.remember`): "Keep me signed in on this device" (default **off** since the owner asked that a shared link never opens without a password) = 30-day cookie, 7-day idle; off = browser-session cookie (no Max-Age: closing the browser signs out), and the server still ends it after 12 h / 2 h idle. The first admin created at setup stays remembered. Carried through the 2FA ticket. Sessions live in the database, so an update never signs anyone out unless the database itself was replaced; Settings → Data storage (admins) shows the file and a "server starts" counter that falls back to 1 if an update replaced it.
- **Request access** (schema v6 table `access_requests`; setting `access_requests` on/off, default on): `POST /api/auth/request-access` gives the same answer for new, repeated, existing-account and bot (hidden `website` field) requests; one pending request per email, none for 24 h after a rejection, per-IP limit (`requestRateLimit`, 5/hour), max 100 waiting. Admins get an in-app notice (kind `access_request`, opens People) and an email if SMTP is on. Approve = the normal Add person dialog prefilled (email locked) posting `access_request_id`; user insert + request update are one transaction, so a handled request or a changed email saves nothing. The approval email never contains the password.
- **Expenses access** (`users.expense_access`, NULL = role default): `need('view')` for list/detail/receipt download/export, `need('edit')` for every change. The UI hides change buttons and opens entries read-only ("Entry details") for view-only people. Set per person on the People page (and when adding someone).
- **Employees and Assets (schema v8, release 7)**: `server/routes/employees.js` and `server/routes/assets.js`; pages `#/employees` and `#/assets` (admins and managers; members see only their own profile and the "Equipment with you" card on Home, linked through `employees.user_id`). Admins add, edit and remove; managers also hand over, return, transfer and log repairs. Asset ID (`asset_tag`) is unique ignoring case, auto `LAP-0001`-style per category when empty; serial numbers are unique among live assets (empty allowed). The database enforces "assigned ⇔ has a person" with a CHECK, one open assignment per asset, and keeps `asset_assignments`, `asset_maintenance`, `asset_history` and `employee_history` forever (triggers). Leaving (resigned/terminated) fills the leaving date and adds an offboarding checklist; people who left cannot receive assets, and a person or asset cannot be removed while equipment is still out. Reports: inventory, assets by employee, warranty, handover log; export Excel/PDF/CSV (`server/tablePdf.js`). Employee documents are stored in `attachments/employee-files/`.
- **Dashboard (release 8)**: `#/dashboard` (admins and managers), one call `GET /api/dashboard?today=` in `server/routes/dashboard.js`. Tiles (open, overdue, due today, completed this month, employees, assets in use, spent this month vs last), Needs attention (overdue, unassigned, approvals waiting for you, assets still with leavers, repairs, warranties ending in 30 days, unfinished offboarding), charts (created vs completed, tasks by status, monthly expenses, spending by category, staff by department), Coming up (14 days: tasks, warranty ends, joinings) and Recent activity (task/asset/employee history; security events stay in the admin audit log). Money appears only for people with Expenses access. Every tile and row links to the page where the work is done.
- **Roles and security (schema v9, release 9)**: roles shown as Super Admin / Admin / Manager / Employee (stored `admin`/`manager`/`member`; Super Admin = `users.super_admin = 1` on an admin). The setup account is Super Admin; the v9 upgrade marks the earliest active admin. Only Super Admins add, promote, demote, switch off, rename or reset the password of admins, sign out or unlock an admin, and give or remove Super Admin (`POST /api/users/:id/super-admin`); there is always at least one active Super Admin. `server/routes/security.js`: login history read from the append-only audit log (`/api/security/logins`, export CSV/Excel, summary with locked accounts and admins without 2-step), your own devices and sign-ins (`/api/me/sessions`, `/api/me/logins`, sign out one or all others), admin `sign-out` and `unlock` per person. Pages: Security (admin nav) and "Where you are signed in" in Settings.
- **Office tools (schema v10, release 10)**: page `/office` ("Office tools" in the nav, visible to everyone) with tabs shown by role. **Requests** (`server/routes/office.js`): anyone raises a maintenance / IT / internet / utility / cleaning / furniture / purchase request; the reporter sees their own and may fix the wording while it is open; admins and managers see all, assign, pick a vendor, set costs, reject (a reason is required) or close; the assignee can work it too. Every change and comment goes to the append-only `office_request_history`; the reporter gets a bell notification when the status changes, and staff when a request is raised. **Vendors** (same module, admin/manager): unique name, contact, phone, email, soft delete. **Supplies** (`server/routes/supplies.js`, admin/manager): stock only changes through append-only `supply_movements` (Received, Issued with "given to", Count with a reason); issuing more than in stock is refused; low stock = quantity at or below the reorder level. **Bills** (`server/routes/bills.js`): utility and rent bills follow the Expenses access rule (view sees, edit adds/pays); overdue and due-in-7-days totals; paid status and paid date are tied by a CHECK. **Announcements** (`server/routes/announcements.js`): admins/managers post; everyone sees current ones on Home until they press "Got it" (`announcement_reads`) or the end date passes. The dashboard adds attention items (urgent/high requests, low stock, overdue bills) and bills in "Coming up". Meetings/events are not a separate module: use tasks and the calendar.
- **Automatic reports (schema v11, release 11)**: Reports → Automatic reports. Admins switch on Daily (covers yesterday), Weekly (last Monday–Sunday) and Monthly (last month) reports, each at a local hour (and weekday / day 1–28), in the admin's browser time zone; choose Admins or Admins and managers; optional PDF email when SMTP is set. `server/adminReport.js` builds one snapshot per report (tasks, petty cash, bills, office requests, equipment, stock, people, failed sign-ins) and draws PDF (`tablePdf`, `madeAt`) and Excel (`writeXlsxBook`, several sheets) from it, so a report never changes; people without Expenses access get money parts removed in the list, view, files and email. `server/routes/autoReports.js`: `tick()` makes each due period once (partial unique index on `report_runs(kind, period_from) WHERE trigger='schedule'`), runs every 5 minutes and 15 s after start from `server/index.js` (catches up after the host paused the app), notifies recipients (bell kind `report`) and the dashboard card "Latest reports". Turning a report on makes the latest one at once. Admins can "Make a report now" (last day/week/month or any dates up to a year) and hide reports (soft; a hidden scheduled period is not made again). `report_runs` rows cannot be changed or deleted (triggers). Task analytics export also offers PDF. Windows without fields now take focus themselves, so Escape closes them.
- **Bell alerts (schema v12, release 12)**: `server/routes/alerts.js`. Warranties (30 days, 7 days, ended; admins + managers; retired equipment skipped), low stock (at/below reorder level; again only after a Received movement; admins + managers), bills (3 days before, due today, overdue; unpaid only; people with Expenses access). Each stage is claimed once in the append-only `alert_log` (key e.g. `bill:12:today:2027-01-05`), and alerts of one type found in one check become one bell message (up to 3 named, "+N more"). Checks run with the report timer (every 5 min, and 15 s after start) and straight after any successful non-GET call under `/api/supplies` or `/api/bills` (early middleware in `app.js`). Settings → Bell alerts: admins switch each type on/off (`settings` keys `alerts_*`, default on) and save their browser time zone (`alerts_timezone`; else a report schedule's zone; else UTC). Bell kinds `alert_warranty|alert_stock|alert_bill` open Assets (warranty filter), Office → Supplies, Office → Bills.
- **Final audit fixes (schema v13, release 13)**: invoice/receipt files on bills (`bill_files`, `server/routes/billFiles.js`; files in `<data>/attachments/bill-files`, Expenses access rule, soft remove + restore, audited; paperclip on each bill in Office → Bills). Yearly expense summary (Expenses period menu has "Whole year"; API adds `byYear` and `periodMonths`). "Download database and uploaded files (.zip)" in Settings → Data storage (`GET /api/system/backup-with-files`, admins; refuses over 500 MB with a File Manager hint) because daily backups cover only the database. New e2e coverage for finishing repairs and warranty filters.
- **Remove everything, including accounts (release 21)**: the Start fresh window has a "Remove everything, including all accounts" tick (`everything: true`). After the same backup, every table except `settings` is emptied (users, sessions, options, access requests and the audit log too; the backup file keeps them), and settings keep only data_id/boot_count/first_boot/last_boot. The owner asked for this to set the tool up again from zero. Because an empty site would let anyone who opens the link create the first Super Admin, the reset stores `setup_code_hash` and returns a one-time code (format xxxx-xxxx-xxxx, shown once in the window, which stays up until "Go to setup"). `/api/setup/status` then says `needsCode: true`, the setup screen shows a "Setup code" field, and `POST /api/setup` refuses without the right code (403, field setup_code); the code is deleted once used. A brand-new install needs no code. The new audit log starts with `system.factory_reset` (by email, with counts and the backup name).
- **Start fresh: clear company data (release 20)**: Settings → "Start fresh" (Super Admin only, own password) → `POST /api/system/clear-data` (server/routes/clearData.js). First `VACUUM INTO <db>.before-clear-<time>.bak` and the attachments folder is renamed to `attachments.before-clear-<time>` (nothing deleted from disk). Then one transaction clears the groups in `CLEAR_GROUPS`: tasks (comments, attachments, approvals, task history, custom templates), expenses (funds, receipts, history), employees and assets (assignments, repairs, histories, checklists, documents), office tools (requests, supplies, bills, vendors, announcements, report runs, notifications, alert log). The append-only triggers on those history tables are dropped and recreated inside that same transaction (ids are reused, so old history must not attach itself to new records). Kept: users and sessions, settings (data id stays), options/lists, report schedules, access requests, password resets, and the audit log, which records `system.data_cleared` with counts and the backup name. The owner asked for this to remove trial data before loading their real file; they chose to keep all accounts and the audit log. To undo: restore the `.before-clear-` file over the database (and the folder back to `attachments`).
- **Trash: simple Delete / Cancel (release 19)**: "Delete forever" in Trash no longer asks to type the task title; the window names the task and offers Delete or Cancel (owner's request). The server still requires `confirmTitle` on `DELETE /api/tasks/:id/permanent` (the page sends it), only admins can do it, it works only on trashed tasks, and the purge stays in the audit log. `confirmDialog({ requireText })` still exists for future use.
- **Change who has an asset from Edit details (release 18)**: Edit details now has a "With" field for assets in stock or with someone (not under repair, damaged or retired). Saving a different person calls the existing transfer (or hand-over) endpoint dated today; "Nobody: in stock" records a return to stock. The details PATCH runs first; if the move fails, the details stay saved and a message says why. The Transfer button is now labelled "Give to someone else". Owner's report: "after assigning, I can't give the same PC to someone else".
- **Two-step sign-in QR that phones can read (release 17)**: the owner's QR was valid (decoded from their screenshot) but 49×49 squares at 180 px ≈ 3 px a square, too fine for a phone camera pointed at a monitor. `otpauthUrl` now leaves out the default `algorithm/digits/period`, `qrDataUrl` uses error level L, 8 px cells and `crispEdges` (≤ 37–41 squares), shown at 260 px with `image-rendering: pixelated`, a "Show bigger" toggle (hidden ≤ 480 px where the "Add to authenticator app on this phone" button applies) and a distance tip; the setup window is wider (`.modal-twofa`). Turning it on accepts a phone clock up to a minute off (`window: 2`); sign-in stays ±30 s. Checked by decoding screenshots: at 35% size with blur the old code fails and the new one reads.
- **Monthly opening and closing balances (release 16)**: `monthStatement()` in `server/routes/expenses.js` walks every month from the first entry with no gaps (each opening = previous closing), returns the months inside the chosen period as `statement` on GET /api/expenses, and carries a period past the last entry but never into future months. The Expenses page shows tiles Balance now · Opening balance · Received · Spent · Closing balance (opening/closing hidden for All time) and a "Monthly balances" table (newest first, 12 then "Show all"; a month opens it; minus balances bold). The Excel export adds a "Monthly balances" sheet; the PDF already had per-fund opening/closing.
- **CEO (view only) role, reliable new logins, access-request notices (release 15, schema v14)**:
  - Role `viewer` in the API ("CEO (view only)" on screen) is stored as `role = 'manager'` plus the new column `users.read_only = 1` (additive migration; the users CHECK constraint is untouched). It sees everything a manager sees (tasks, board, calendar, reports, dashboard, employees, assets, office, expenses as "Can view"); People, Security and Audit stay admin-only.
  - A server-wide guard in the session middleware refuses every POST/PUT/PATCH/DELETE from a read-only account with 403 "Your account is view-only…", except its own sign-in, password, two-step sign-in, devices and mark-as-read (`READ_ONLY_ALLOWED`). Refusals are audited (`access.denied`, reason `view_only`). Screens: a "View only" note on top, no quick add / + button / add buttons / "Get set up"; a CEO starts on the Dashboard. Changing someone to or from CEO signs them out.
  - Sign-in also accepts a password pasted from a chat app: if the exact password fails, it tries once with surrounding spaces, invisible characters and "smart" dashes cleaned up. Wrong passwords are still refused and counted.
  - New temporary passwords are phone-friendly (`abcd-2345-wxyz`: small letters and digits, no look-alikes). After adding someone or resetting a password, a "Send … their sign-in details" window gives the link, email and password as one message (Copy, or Share on phones).
  - Access requests: admins now get a bell notice every time, also when the email already has an account ("use Reset password"), the account is switched off, or the person asks again. At most one identical notice an hour; bot sign-ups stay silent; the person always sees the same answer.
- **Import from every file type (release 14)**: `server/importFormats.js` adds native readers for old Excel `.xls` (OLE2 + BIFF8, all sheets, date formats → ISO dates) and old Word `.doc` (Word 97–2003 piece table; tables → tab lines), OpenDocument `.ods`/`.odt`, PowerPoint `.pptx` (slide titles skipped), RTF, HTML (tables or lists; headings skipped), XML (Excel 2003 XML or any repeated record element), email `.eml` (plain/HTML body, quoted-printable/base64, quotes and signature dropped; subject when the body is empty), and text in UTF-8 / UTF-16 / Windows-1252 (Excel "Unicode text" export is read as a table). Any other plain-text file is read line by line. Refused with a helpful message: photos/scans, archives, programs/media/fonts, Apple Numbers/Pages/Keynote, Outlook `.msg`, old `.ppt`, damaged old Office files. Text is treated as a table only when its first row is a real header (short cells, no quick-add marks, at least half the cells exact field names). The Import page no longer limits the file picker. Expenses import also reads `.xls` (every sheet), `.ods`, TSV/text tables and HTML tables. Sample files for tests: `tests/fixtures/import/` (made with LibreOffice, invented data).
- **Parked work**: meetings and events sit unreviewed on branch `claude/ecstatic-wright-fkovf1` (commit "WIP: meetings and events"). It was started in this session from a "Build meetings" button, interrupted, then declined ("Not now"). It also claims schema v13, so before it could ever be used it must move to v14. Do not merge or deploy it without the owner's approval.
- **Deploy guard**: a local `.git/hooks/pre-push` refuses pushes to the `hostinger` remote from any branch but `claude/admin-task-manager-prd`, with a `WIP` commit in history, or with uncommitted changes. Local only (not in the repo); re-create it in a new clone.
- **Phones** (screens 900 px wide or less) get the bottom nav + **+** button. Laptops get the sidebar + quick-add bar.

## 6. QA status
- Last full run (release 21, remove everything): **1214 passed**, 1 known fluke (tasks Undo, iPhone SE); unit 132/132.
- Release 20 (Start fresh): **1196 passed**, 1 known fluke (tasks Undo, iPhone SE); unit 130/130. The axe drawer check now waits for the slide-in fade to finish (it measured half-faded text under load).
- Release 19 (Trash confirm): **1171 passed**, 2 timing flukes on iPhone SE (tasks Undo, known; an import test that loaded two files in one test, now split into one file per test, 25/25); unit 128/128.
- Release 18 (asset holder in Edit details): **1172 passed**, 1 known test-data fluke (tasks Undo on iPhone SE); unit 128/128.
- Release 17 (QR): **1160 passed**, 1 known test-data fluke (tasks Undo on iPhone SE); unit 128/128.
- Release 16 (monthly balances): **1153 passed**, 2 known timing flukes (tasks Undo on iPhone SE; an automatic-report row raced by another screen size, test now filters by "Automatic"); unit 125/125.
- Release 15 (CEO role / logins / request notices): **1142 passed**, 1 known test-data fluke (tasks Undo on iPhone SE); unit 122/122.
- Release 14 (import every file type): **1106 passed, 1 timing fluke** (tasks Undo on iPhone SE; passed 5/5 alone and 107/107 for the whole file); unit 115/115.
- Release 13 (final audit): 1089 passed; unit 110/110.
- Release 12 (bell alerts): 1035 passed; unit 105/105.
- Release 11 (automatic reports): 1011 passed; unit 101/101.
- Release 10 (office tools): 992 passed; unit 97/97.
- Release 9 (roles and security): 956 passed; unit 89/89.
- Release 8 (dashboard): 932 passed; unit 84/84.
- Release 7 (employees and assets): 920 passed; unit 82/82.
- Release 6: **854 passed, 0 failed, 107 skipped on purpose**; unit 65/65. Release 5: 806 passed; unit 60/60. Release 4: 752 passed. Previous release: 522 passed (API-only checks run on one device only; laptop-only and phone-only checks are skipped on the other devices).
- Device profiles: Desktop 1440, Laptop 1280, iPad gen 7, Pixel 7, iPhone 14, iPhone SE (320 px).
- **Only Chromium** exists in the build environment. iOS sizes are emulated on Chromium, and real WebKit and Firefox have **not** been run.
- 10 defects were found and fixed; see the QA report. The most important was the new-task title box grabbing focus after every redraw, which caused early saves.

### Test-writing gotchas
- `browser.newContext()` inherits the file's `test.use({ storageState })`. Use the `ANON` helper for a signed-out window.
- The test database is shared by parallel workers. Always use unique titles (`uid()`), and never act on "the first card".
- Drag tests: drop near the top of the target (`targetPosition`) and drag a card that is first in its column, or the page scrolls mid-drag and the wrong card moves. A busy month day shows only 3 chips (+N more): use the Week view.
- Run axe colour-contrast checks only after waiting ~300 ms when the theme switches, so colour transitions have finished.

## 7. Open items / next steps
- [ ] Confirm with the user what "no copy paste" meant.
- [ ] Open a pull request into `main` (the user hasn't decided yet).
- [x] Release 2: two-step sign-in, file attachments, approvals, time limits, reports, audit log export.
- [x] Release 6: new Home, Keep me signed in, new-version bar, install button, Data storage card, explainers removed.
- [x] Receipt photos in the Add expense form (camera on phones, shrink to 2000 px JPG, upload after save).
- [x] Release 5: Request access (sign-in page) with admin approval on People; app icons for installing; generated temp password always valid.
- [x] Release 4: forgot password by email (needs SMTP_* in hPanel), view-only Expenses access per person.
- [ ] Turn on SMTP on the live site (the user must create a Gmail app password or a Hostinger mailbox and enter it in hPanel).
- [x] Release 3: Expenses (petty cash funds, import of the user's cash book, receipts, charts, export).
- [ ] Expenses ideas not built: monthly budgets per category with alerts, approval for large expenses, linking an expense to a task, recurring bills that create expenses automatically.
- [ ] Receipts are not inside the JSON backup either (they live in `attachments/receipts/`).
- [ ] From the PRD, not built yet: SSO (SAML/OIDC), SCIM, passkeys, email/Slack notifications (reminders are in-app only), automation rules, free-form custom fields, an IP allowlist, an audit retention screen, multi-step approval chains.
- [ ] Files are not inside the JSON backup: back up the `attachments/` folder next to the database together with the `.db` file.
- [ ] Import: OCR for scanned PDFs; old .xls/.doc.
- [ ] Offline editing with a sync queue (today drafts are kept locally and saving needs the network).
- [ ] Add WebKit/Firefox projects when the browsers are available (`npx playwright install webkit firefox`).
- [x] Hosting target chosen: **Hostinger Web App from GitHub**. Guide: `docs/DEPLOY-HOSTINGER.md`. The same-origin check compares host only (not scheme), so it works behind an HTTPS proxy. `PORT` may be a number or a socket path.
- [ ] Confirm on Hostinger that the data survives a redeploy. **On 2026-12-23 it did not:** the log showed `Opsly database: (default in the data folder)` (DB_PATH not reaching the app), so each deploy wiped the database. Fixed in code: `chooseDbPath()` in server/db.js uses `~/asmin-data/asmin.db` whenever PORT is set and DB_PATH is missing; a database inside the app folder logs a WARNING and shows admins a banner (`storageAtRisk`). Keep `DB_PATH=~/asmin-data/asmin.db`.
- [ ] Optional: a Dockerfile for other hosts.
- [ ] Office ideas not built: a bill paid here does not create an Expenses entry yet; recurring bills; purchase orders with approval; photos on requests; a meeting-room booking calendar.

## 8. Branches
- `claude/admin-task-manager-prd`: all current work (PRD + app + tests + docs).
- `claude/ecstatic-wright-fkovf1`: older branch with only the PRD commit.
- Deploy repo for Hostinger: `MUHAMMADNAEEM971/admin-app` (private), branch `main` = this branch. Push updates to both: `git push origin claude/admin-task-manager-prd` and `git push hostinger claude/admin-task-manager-prd:main`.
