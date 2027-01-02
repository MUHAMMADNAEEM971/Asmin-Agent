# Opsly: Admin Task Manager

A secure, easy-to-use web app where company admins (IT, HR, office, finance) plan, assign and track their work. It works on laptops and phones, and can be installed on a phone's home screen like an app.

Theme: two brand colours, **Electric blue** `#2432dd` for actions and trust, and **Lime** `#abfb4e` for highlights and things that need attention. Light and dark mode are included.

| Laptop | Phone |
|---|---|
| ![Home](docs/screenshots/desktop-home.png) | ![Phone home](docs/screenshots/mobile-home.png) |
| ![Board](docs/screenshots/desktop-board.png) | ![Quick add](docs/screenshots/mobile-quick-add.png) |
| ![Calendar](docs/screenshots/desktop-calendar.png) | ![Phone calendar](docs/screenshots/mobile-calendar.png) |
| ![Import & export](docs/screenshots/desktop-import-export.png) | ![Task form](docs/screenshots/desktop-task-form.png) |
| ![Reports](docs/screenshots/desktop-reports.png) | ![Phone reports](docs/screenshots/mobile-reports.png) |
| ![Expenses](docs/screenshots/desktop-expenses.png) | ![Phone expenses](docs/screenshots/mobile-expenses.png) |
| ![Approvals on Home](docs/screenshots/desktop-home-approvals.png) | ![Approval on a task](docs/screenshots/mobile-task-approval.png) |
| ![Files on a task](docs/screenshots/desktop-task-files.png) | ![Two-step sign-in setup](docs/screenshots/desktop-two-step-setup.png) |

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

Settings (environment variables): `PORT` (default 3000), `HOST` (default 127.0.0.1, or 0.0.0.0 when the host sets `PORT`), `DB_PATH` (default `data/opsly.db`, or `data/asmin.db` if that older file already exists; `~/` means the home folder, relative paths start at the app folder), `COOKIE_SECURE=1` when running behind HTTPS, `TRUST_PROXY=1` when running behind a reverse proxy, `APP_ORIGIN` for a custom domain if saves are blocked.

**Put it live on Hostinger (Web App from GitHub):** see [docs/DEPLOY-HOSTINGER.md](docs/DEPLOY-HOSTINGER.md).

## Features

**Easy for beginners**
- Quick add in plain language: `Pay internet bill friday !high #finance @sara every month`. The app picks out the date, priority, category or label, person and repeat, and shows them as tags while you type.
- A welcome card with three first steps, helpful empty screens, and plain-language error messages.
- On phones: a bottom navigation bar, a large **+** button, full-screen panels and big tap targets.
- Keyboard shortcuts on laptops: `N` new task, `/` search, `G` then `H`/`T`/`B`/`C` to switch pages, `Ctrl+S` save, `?` help.

**Task management**
- List, Board and Calendar views.
- **Board (Kanban):** tasks are cards in columns (To do → In progress → Review → Done). Drag a card to change it (or use ⋯ on phones). Group by status, priority, person or category; a column with more than 8 open cards gets a green top line. A "What is the Board?" note explains it in the app.
- **Calendar:** Month, Week and Agenda views. Busy days are shaded, tasks are coloured by priority, overdue days are marked. Drag a task to another day to reschedule it (with Undo), drag a task from the "No due date" tray to plan it, and download the visible period as an `.ics` calendar file.
- **Task form:** status, priority, assignee, category, due date + time, start date, repeat, reminder, department, location, time estimate, time spent, "blocked by" another task, labels, description, checklist, comments. Category, department and location lists can be extended from the form ("+ Add new…") and managed in Settings.
- Repeating tasks: daily, every weekday, weekly, every 2 weeks, monthly, every 3 months, yearly. The next task is created exactly once.
- **Bulk actions:** select tasks and change status, priority, assignee, category, due date, department or location, or delete them, all with Undo. Tasks someone else just changed are skipped, never overwritten.
- **Notifications bell:** reminders that are due, plus assignments, comments, @mentions and "unblocked" messages.
- **Templates:** 17 ready-made workflows (HR, IT, finance, office, compliance) with search and filters. Edit the checklist, dates, person and priority before creating. Save any task as your own template, or build one from scratch.
- Search, filters and sorting. Your filters are remembered.
- Home: my overdue tasks, due today, next 7 days, done this week.

**Approvals and time limits**
- **Ask for approval** on any task (a purchase, leave, access): choose a manager or admin and add a note. They see it on Home under "Waiting for your approval" and in the bell, and approve or reject (a rejection needs a reason). The task can't be marked done while it waits, and every step is in its History.
- **Time limits:** set "Start within" and "Finish within" (1 hour to 30 days). Tasks show "Start within 2 h", "Not started in time" or "Past time limit", and the task list can filter tasks that are past a limit.

**Files on tasks**
- Add receipts, contracts, screenshots and forms to a task (drag and drop or tap to choose): images, PDF, Word, Excel, PowerPoint, text, CSV and ZIP, up to 10 MB each. Images show a preview. Removing a file can be undone, and removed files can be brought back later.

**Home**
- My work at a glance: Overdue, Today, Next 7 days, with Later and No date folded away. Switch to "Created by me" to follow work you handed to others. A short setup list ticks itself off.
- New versions show a small "Refresh" bar; you stay signed in. "Keep me signed in" is off by default (closing the browser signs you out); tick it on your own device to stay signed in for 30 days.
- Install as an app from Settings → Install the app (or the browser menu; on iPhone: Share → Add to Home Screen).

**Accounts**
- **Forgot password?** on the sign-in page sends a one-time link to the person's email (set up SMTP in the hosting settings; see the deploy guide). The link works once, expires in 30 minutes and signs the person out everywhere.
- **Request access** on the sign-in page: people without an account ask to join; the admin approves (choosing role and Expenses access) or rejects on the People page. It can be switched off there.
- The admin chooses who can see Expenses on the People page: *No access*, *Can view* (read-only) or *Can edit*.

**Expenses (petty cash)**
- For managers and admins: keep each cash fund (for example office petty cash and the lunch fund) with what was spent, what came in and the balance now. Add an expense or cash received in a few taps, attach a receipt photo, and see spending by category and month. Import your existing petty cash Excel sheets as they are (Opsly checks the running balance against your sheet and never adds the same row twice), and export to Excel, CSV or a printable PDF report (summary per fund, spending by category, every entry with its balance). Edits keep a history, and removed entries can be brought back.

**Dashboard (managers and admins)**
- One page for the whole office: open and overdue tasks, people, equipment and this month's spending.
- "Needs attention" lists only what needs doing, with a link to each: overdue or unassigned tasks, approvals, equipment still with people who left, repairs, warranties ending, urgent office requests, low stock and overdue bills.
- "Coming up (next 14 days)" and recent activity.

**Employees and IT assets (managers and admins)**
- Employee records: job, department, manager, joining date, status (probation, active, on leave, left) and documents. Each person has onboarding and offboarding checklists.
- Asset register: laptops, monitors, phones, furniture and more. Each asset has its own ID (e.g. LAP-0001), serial number, warranty date and condition.
- Hand equipment over, transfer it or take it back, with a full history. Repairs and services have costs. Employees see "Equipment with you" on Home.
- Reports and exports (Excel, PDF, CSV): inventory, who has what, warranties and handovers.

**Office tools**
- **Requests (everyone):** report a repair, IT, internet, electricity, cleaning or furniture problem, or ask for a purchase. You can follow it to the end and are told when it changes. Managers assign it, choose a vendor, record costs and close it.
- **Supplies:** stock with reorder levels. Stock only changes through Received, Issued (to whom) and Count (why), so every number is explained.
- **Bills:** electricity, gas, water, internet and rent, with due dates and paid status. Who can see bills follows their Expenses access.
- **Vendors:** suppliers, technicians and utility companies, with contacts.
- **Announcements:** shown on everyone's Home until they press "Got it" or the end date passes.

**Expenses: monthly balances**
- Every month shows its opening balance (last month's closing), money received, money spent and closing balance, on screen and in the Excel export.

**Roles**
- Super Admin, Admin, Manager, Employee, and **CEO (view only)**: sees everything a manager sees, cannot change anything (the server refuses every change).

**Import from almost any file**
- Tasks: Excel (.xlsx, old .xls), CSV/TSV, OpenDocument (.ods, .odt), Word (.docx, old .doc), PDF, PowerPoint (.pptx), RTF, HTML, XML, JSON, email (.eml), calendar (.ics) and any text file. Expenses: Excel (.xlsx, .xls), OpenDocument, CSV/TSV, text and HTML tables.

**Bell alerts**
- The bell warns about warranties ending (30 and 7 days before, and when ended), supplies at their reorder level, and bills due (3 days before, on the day, overdue; only for people with Expenses access). Each alert is sent once; admins switch each type on or off in Settings.

**Automatic reports**
- Daily, Weekly and Monthly office reports made on a schedule you choose (Reports → Automatic reports): tasks, spending, bills, office requests, equipment, stock and people in one report, saved as **PDF and Excel**. Recipients get a bell notice and see it on the dashboard; with email set up they also get the PDF by email. Make a report now for the last day, week, month or any dates.

**Reports**
- For managers and admins: completed vs created per week, overdue by person and category, median time to finish, on-time rate, time limits met and approvals waiting, for the last 7 days to 12 months. Download as CSV or Excel. Every chart can also be shown as a table.

**Import & export**
- **Import** from Excel (.xlsx), CSV/TSV, PDF, Word (.docx), TXT, Markdown, JSON and calendar (.ics) files: choose a file → match columns (guessed for you) → check every row → import. All or nothing, duplicates skipped, new categories created, and one click to undo the import. Text files take one task per line in quick-add style. Sample Excel/CSV templates are included.
- **Export** to Excel, CSV, PDF, Word, Calendar (.ics), JSON, Markdown and Text: all tasks, or exactly the tasks you have filtered. A PDF made by Opsly can be imported back exactly.

**No data loss, no history loss**
- Drafts save on the device as you type. A reload, browser crash or expired session doesn't lose your typing.
- Closing a panel or changing page with unsaved changes asks you to **Save**, **Discard** or **Keep editing**.
- If two people edit the same task, the second save is stopped and shows a choice: keep your changes or use theirs. Nothing is overwritten silently.
- **Undo** appears after completing, moving, editing and deleting tasks.
- Deleting moves a task to the **Trash**, where it can be restored. Only an admin can delete permanently, by typing the task's title to confirm, and a snapshot is still kept.
- Every change is recorded in the task's **History**, and any change can be undone from there with **Restore this version**.
- History and the audit log are append-only: database rules block edits and deletes, even from an admin.

**Security**
- Roles: **Super Admin**, Admin, Manager and Employee, checked on the server for every request. Only a Super Admin can manage other admins, and there is always at least one.
- **Security page** (admins): sign-ins and failed attempts, locked accounts (with Unlock), admins without two-step sign-in, and login history you can export. Every person sees where they are signed in (Settings) and can sign out other devices.
- Passwords are hashed with scrypt. They must be at least 10 characters with letters and numbers, can't be a common password, and can't contain the email name.
- The account locks for 15 minutes after 5 failed sign-ins. Sign-in attempts are also rate-limited, and the error message never reveals whether an email exists.
- The session cookie is HttpOnly and SameSite=Strict. Sessions end after 2 hours idle or 12 hours total. Deactivating a user, changing their role or resetting their password signs them out everywhere.
- Protection against cross-site request forgery: a security token, JSON-only requests and a same-origin check.
- Strict Content Security Policy and other security headers. Everything a user types is displayed as plain text, so it can never run as code.
- **Two-step sign-in** with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy…): scan a QR code, then sign in with your password plus a 6-digit code. 10 one-time backup codes for a lost phone. Admins can reset it for someone and can require it for admins and managers, or for everyone.
- An audit log records sign-ins, failed attempts, lockouts, two-step sign-in changes, files, approvals, admin actions, refused access and exports. Admins can export it as CSV or Excel, filtered by activity and dates.
- CSV and Excel exports block spreadsheet formula injection. Uploaded files are checked for size, row count and zip bombs.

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
  routes/      Two-step sign-in, files, approvals, reports, expenses
public/        Front end (plain ES modules, no build step)
  js/views/    Home, Tasks, Board, Calendar, Templates, Import & export, Expenses, Reports, Trash, People, Audit, Settings, Sign-in
tests/unit/    Parser, recurrence, validation, password, append-only, restart, import and export tests
tests/e2e/     Playwright scenarios (positive + negative) on every device
docs/          Product requirements document, QA report, screenshots
```
