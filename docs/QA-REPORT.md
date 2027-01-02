# QA Report: Opsly (formerly Asmin) Admin Task Manager

**Date:** 2027-01-01 · **Build:** branch `claude/admin-task-manager-prd` (release 14: import every file type)

## Result

| Suite | Result |
|---|---|
| Unit tests (`node:test`) | **115 / 115 passed** |
| End-to-end tests, release 14 (import every file type) | **1106 passed**, 1 timing fluke re-run clean (5/5 alone, 107/107 whole file) |
| End-to-end tests (Playwright), release 13 (final audit) | **1089 passed, 0 failed**, 112 skipped on purpose |
| Database upgrade v12 → v13 | Accounts and tasks kept, `before-v13` backup written, new table added |
| End-to-end tests, release 12 (bell alerts) | 1035 passed, 0 failed |
| Database upgrade v11 → v12 | Accounts and tasks kept, `before-v12` backup written, new table added |
| End-to-end tests, release 11 (automatic reports) | 1011 passed, 0 failed |
| Database upgrade v10 → v11 | Accounts and tasks kept, `before-v11` backup written, new tables added |
| End-to-end tests, release 10 (office tools) | 992 passed, 0 failed |
| End-to-end tests, release 9 (Super Admin, security) | 956 passed, 0 failed |
| End-to-end tests, release 8 (dashboard) | 932 passed, 0 failed |
| End-to-end tests, release 7 (employees, assets) | 920 passed, 0 failed |
| Database upgrade v8 → v9 | Earliest active admin becomes Super Admin; no data changed (unit test) |
| Live site after each of releases 7–10 | Same `data.id` (`dd850a890545`), no setup screen, new areas answer 401 without sign-in |
| End-to-end tests, release 6 | 854 passed, 0 failed |
| End-to-end tests, release 5 | 806 passed, 0 failed |
| End-to-end tests, release 4 | 752 passed, 0 failed |
| End-to-end tests, release 3 | 716 passed, 0 failed |
| Database upgrade v3 → v4 | Tasks kept, one backup copy written, second start writes no extra backup (unit test) |
| End-to-end tests, release 2 | 660 passed, 0 failed, 97 skipped on purpose |
| Database upgrade from the live version (v2 → v3) | **All tasks, history, audit and comments identical**; backup copy written; sign-in works |
| End-to-end tests, Opsly release 1 | 522 passed, 0 failed, 97 skipped on purpose |
| New feature + device specs repeated twice (stability check) | **429 passed, 0 failed** |
| Earlier release (Asmin) | 379 passed, 0 failed, 84 skipped |

Why tests are skipped on purpose: API-level security checks run once, on Desktop 1440, because they don't depend on screen size. Laptop-only checks (mouse drag-and-drop, keyboard shortcuts) are skipped on phones, and phone-only checks (tap-target size) are skipped on laptops.

### Devices tested

| Profile | Screen | Layout |
|---|---|---|
| Desktop 1440 | 1440×900 | Sidebar |
| Laptop 1280 | 1280×720 | Sidebar |
| Tablet iPad (gen 7) | 810×1080, touch | Bottom bar + **+** button |
| Android Pixel 7 | 412×839, touch | Bottom bar + **+** button |
| iPhone 14 | 390×664, touch | Bottom bar + **+** button |
| iPhone SE (small) | 320×568, touch | Bottom bar + **+** button |

> **Limitation:** only the Chromium browser is installed in the test environment, so phone and tablet profiles use Chromium with each device's screen size, touch and mobile settings. Real Safari (WebKit) and Firefox were **not** run. Install them with `npx playwright install webkit firefox` and add projects to `playwright.config.js` to cover them.

## Scenario coverage (positive ✅ and reverse/negative ⛔)

### Sign-in and sessions (`auth.spec.js`)
- ✅ Valid sign-in lands on Home. Session survives a reload. Email is case-insensitive and trimmed. Show-password toggle works.
- ⛔ Wrong password: generic error, password field cleared.
- ⛔ Unknown email: the *same* message (no account enumeration).
- ⛔ Empty fields are checked before anything is sent.
- ⛔ After 5 failed attempts the account locks, and even the correct password is refused. The audit log records it, and an admin password reset unlocks it.
- ⛔ A deactivated user can't sign in, and their open session ends immediately.
- ✅ Sign-out: reload and the back button don't get back in, and the API returns 401.
- ✅ Changing your password signs out your other devices.
- ⛔ First-run setup can't be repeated to create a second owner.

### Task lifecycle (`tasks.spec.js`)
- ✅ Quick add reads the date, priority, category and labels from plain text.
- ✅ Full editor with every field. Everything is still there after a reload.
- ⛔ Blank title rejected. Quick add with only tags and no title is refused.
- ⛔ Script injection in a title or description is shown as plain text and never runs.
- ⛔ The API rejects invalid input: title over 200 characters, unknown priority or status, invalid date (Feb 30), deactivated or unknown assignee, more than 10 labels, empty checklist item, description over 5000 characters, malformed request data.
- ✅ An edit appears in History with old → new values.
- ✅ One-tap complete, then Undo. Undo of a saved edit.
- ✅ Restore an earlier version from History.
- ✅ Checklist add, tick and progress. Comments, with an empty comment refused.
- ✅ A repeating task creates the next one **exactly once**, even if it's toggled done/not done again.
- ✅ Delete, then Undo. Restore from Trash keeps every field and the full history.
- ⛔ "Delete forever" stays disabled until the exact title is typed, and the audit log keeps a record.
- ⛔ A trashed task can't be edited. A live task can't be deleted permanently.
- ✅ Search, filters and sort, remembered after a reload. ⛔ No results shows a helpful message, and special characters like `%` and `_` are searched as normal text.
- ✅ Dashboard cards open the matching filtered list.

### No data loss / no history loss (`data-safety.spec.js`)
- ✅ The draft of a **new** task survives a page reload or crash and can be restored.
- ✅ The draft of an **edit** survives a reload, and is never applied without asking.
- ✅ Closing with unsaved changes offers Keep editing / Discard / Save, and changing page is guarded too.
- ✅ Discard really discards (no leftover draft).
- ⛔ **Two people edit the same task:** the conflict is detected, "Keep mine" saves only *my* fields, and the other person's change is kept.
- ✅ "Use theirs" loads the latest version.
- ⛔ **Server unreachable** while saving: an error is shown, the edits stay in the panel, and a retry succeeds.
- ✅ An offline banner appears when the connection drops.
- ⛔ **Session expires mid-edit:** after signing in again, the panel reopens with the draft.
- ✅ An unsent comment is kept when the panel closes.
- ✅ History records every action in order. Saving without changes adds nothing.

### Roles and web security (`rbac-security.spec.js`)
- ⛔ Members don't see the People or Audit pages, and opening them directly shows "Admins only".
- ⛔ A member opening someone else's task sees it read-only, with no Save or Delete.
- ✅ A member can edit a task assigned to them, but can't delete it.
- ⛔ A member calling admin APIs or editing or deleting others' tasks directly gets **403**. The attempt is audited and the data is untouched.
- ⛔ An admin can't demote or deactivate themselves.
- ⛔ Weak, common, letters-only or duplicate passwords and emails are rejected.
- ⛔ Cross-site request forgery: a change without the security token gets 403. Form-encoded requests get 415. Cross-origin requests get 403.
- ✅ Security headers (Content Security Policy, framing blocked, nosniff, no X-Powered-By), cookie flags (HttpOnly, SameSite=Strict), and API responses marked never to be cached.
- ⛔ CSV export neutralises spreadsheet formulas (`=HYPERLINK(...)`).
- ⛔ API calls without a session get 401. Unknown routes get 404.

### Admin tools (`admin.spec.js`)
- ✅ The onboarding template creates its 7-item checklist. The IT check template repeats monthly.
- ⛔ A template that needs a name won't continue without one.
- ✅ Add a person, change their role, deactivate and reactivate them.
- ⛔ Duplicate email and weak password errors appear on the right field. An admin can't change their own role.
- ✅ The audit log records events, and its filter works.

### Every device (`devices.spec.js`, run on all 6 profiles)
- ✅ No page scrolls sideways (all 9 pages).
- ✅ The right navigation for the device: sidebar, or bottom bar with **+** button and "More" menu.
- ✅ Adding a task the natural way on each device. The task panel fits the screen, with Save visible.
- ✅ Phone buttons are at least 40 px tall.
- ✅ Board: move a card with the menu (touch and keyboard) and by drag-and-drop (laptops).
- ✅ Calendar: tap a day to see its tasks. "Add on this day" fills in the date.
- ✅ The dark mode choice is remembered.
- ✅ Keyboard shortcuts work.
- ✅ Accessibility check (axe-core, WCAG 2 A/AA): **no serious or critical problems** on Home, Tasks, Board, Calendar, the task editor and Sign-in, in **light and dark** themes.

### Opsly release features (`features.spec.js`, all 6 profiles)
- ✅ Calendar Week and Agenda views; the chosen view is remembered. ✅ Drag a task to another day reschedules it (laptops). ⛔ Undated tasks appear in the "No due date" tray, never on a day.
- ✅ Board explainer shows; grouping by priority and dragging a card changes its priority. ⛔ A filter that matches nothing leaves every column empty.
- ✅ Template search, untick and add checklist steps, create. ✅ Custom template: save, use, delete. ⛔ A custom template needs a name; built-in templates can't be deleted; due-in-days out of range is refused.
- ✅ CSV with real-world headers: columns guessed, 2 ready + 1 with problems, import, check fields, Undo removes them. ✅ Plain text file, one task per line. ⛔ `.xls`, a broken `.xlsx` and an expired upload are refused with a message. ⛔ Without a title column the preview is blocked.
- ✅ All 8 export formats download and are real files (zip, PDF, calendar). ✅ Export scope and Excel download from the UI. ⛔ Unknown format → 400; signed out → 401.
- ✅ Bulk change priority, then Undo. ⛔ A task someone else changed is skipped, not overwritten; fields that can't be bulk-edited are refused.
- ✅ New task fields all save (due time, start date, every weekday, reminder, custom department, estimate). ⛔ Start after due, a time without a date, an invalid time, an unknown category, finishing a blocked task, a dependency cycle and a self-dependency are all refused by the server. ⛔ Members can add list items but can't rename or hide them.
- ✅ Duplicate copies the task with an unticked checklist. ⛔ Duplicating a missing task → 404.
- ✅ Assigning a task notifies the person, and the bell shows it. ⛔ Nobody is notified about their own actions.

### Release 2: two-step sign-in (`twofa.spec.js`)
- ✅ Turn on in Settings (password → QR code → code → 10 backup codes, must tick "saved" first), then sign in with password + code (6 digits submit by themselves).
- ✅ A backup code signs in once and shows how many are left. ⛔ The same backup code again is refused.
- ✅ Admin resets someone's two-step sign-in from People; they can sign in with the password again.
- ⛔ Wrong password or wrong code can't turn it on. ⛔ Five wrong codes lock the account (423), even the right password is then refused; a made-up sign-in ticket is refused. ⛔ A code that was already used can't be replayed (unit + API check).
- ⛔ Only admins set the organisation rule or reset others; an admin without two-step sign-in can't require it (so they can't lock themselves out); unknown rule values are refused.

### Release 2: files on tasks (`attachments.spec.js`)
- ✅ Add an image and a PDF; image preview loads; download keeps the file name; remove + Undo; history records added/removed/restored.
- ✅ A removed file comes back from "Show removed files".
- ⛔ `.exe` refused in the browser; a fake `.png` (really a script) refused by the server by content; `.html`, empty, broken and over-10 MB files refused.
- ⛔ A member who can't edit the task can't add files or remove someone else's file, and sees no upload or remove buttons. ⛔ Signed-out visitors can't download (401).

### Release 2: approvals and time limits (`approvals.spec.js`)
- ✅ A member asks a manager; the row shows "Awaiting approval"; the manager sees it on Home, approves with a comment; the member can then finish the task; history has every step.
- ✅ Rejecting needs a reason; the requester sees it and can "Ask again".
- ⛔ The task can't be marked done while waiting (also via bulk edit, which uses the same rule). ⛔ A member can't be the approver; nobody approves their own request; only one pending request per task; only the named approver (or an admin) decides; outsiders can't ask or cancel, or list all approvals.
- ✅ "Start within" and "Finish within" save from the form and show their status; starting work marks the start limit as met. ⛔ Start limit longer than finish limit, under 5 minutes, or not a number is refused. ✅ Unit test: ok / warn / late / met / missed, and the "past a time limit" filter finds only late tasks.

### Release 2: reports and audit export (`reports.spec.js`)
- ✅ Tiles and charts appear with a legend and a table view; changing the period works; CSV and Excel download; the CSV has the right sections.
- ✅ Admin exports the audit log as CSV and Excel, filtered by activity; the export is itself recorded.
- ⛔ Bad period, format, dates or filter → 400; "From" after "To" is caught in the form. ⛔ Members get 403 and see "Managers and admins only"; managers see reports but can't export the audit log; signed out → 401.
- Chart colours checked with a colour-vision validator in light and dark mode (CVD separation ΔE ≥ 30; blue `#2432dd` + deeper lime `#5f9e14` pass contrast on white, and `#6f78f5` + `#70aa28` on dark). Every bar also has a value label and every chart has a table view.

### Release 6: Home, staying signed in, updates, install (`home.spec.js`, `tests/unit/system.test.js`)
- ✅ Home groups my open work into Overdue / Today / Next 7 days (open) and Later / No date (folded, remembered after reload); summary counts are right; "Created by me" lists work handed to others; long sections show 5 and "Show N more"; managers see a Team card.
- ⛔ Done tasks, the old welcome banner, explainer boxes and the text "null" are not shown; my own task is not under "Created by me"; members get no Team card; an empty Home says "You are all caught up"; the setup list stays hidden once hidden.
- ✅ "Keep me signed in" (on by default) gives a 30-day session that survives an idle gap and the 2FA step. ⛔ Unticked gives 12 h; only `remember: true` counts; signing out ends a remembered session.
- ✅ A new build shows "A new version of Opsly is ready · Refresh"; refreshing keeps you signed in. ⛔ Same build or a failed check (server restarting) shows nothing.
- ✅ Settings: "Install the app" for everyone; "Data storage" for admins (file, size, server starts). ⛔ Members cannot see storage (403).
- Fixed while testing: Calendar day counts were too faint in dark mode on busy days (axe).

### Receipt photos while adding an expense (`expenses.spec.js`)
- ✅ The Add expense form has **Receipt photos**: *Take photo* (phones open the camera) and *Choose file*; previews show before saving; files upload right after the entry is saved. Large phone photos are shrunk to a 2000 px JPG first.
- ⛔ Non-photo/PDF files are refused before saving; a removed file is never uploaded; a fake image saves the entry once and says which receipt failed.

### Release 5: Request access (`requests.spec.js`, `tests/unit/requests.test.js`)
- ✅ Sign-in page shows "Don't have an account? Request access". Name, email and an optional note go to the admin, who gets a notification (and an email when SMTP is on).
- ✅ Admin approves on People: the Add person form opens with name and email filled in (email locked), they choose role and Expenses access; the person gets an "approved" email (never the password) and can sign in.
- ⛔ Before approval the person cannot sign in. ⛔ A rejected person gets no account, and asking again within a day adds nothing. ⛔ Existing emails, repeated requests and bots get the same answer and create nothing. ⛔ Missing name, bad email, long note refused. ⛔ A handled request cannot be approved again, and its email cannot be swapped (nothing is saved). ⛔ Members, managers and signed-out visitors cannot see or decide requests. ⛔ Per-IP limit and a cap of 100 waiting requests. ⛔ When the admin switches requests off, the button disappears and the API refuses.
- ✅ The setup screen has "Already have an account? Sign in". ⛔ If no such account is saved, the sign-in page warns not to create a new account (the data is stored elsewhere) and offers to go back to setup. ⛔ Request access is refused until an admin exists.
- Also: PNG app icons (Chrome reports the app installable), and the generated temporary password could rarely miss a digit; fixed and tested 3000 times.

### Release 4: forgot password and view-only Expenses (`access.spec.js`, `tests/unit/access.test.js`)
- ✅ "Forgot password?" → email → link → new password (rules checklist, typed twice) → back to sign-in with a note and the email filled in → signs in with the new password. The token is removed from the address bar.
- ⛔ Unknown and deactivated emails get the same answer and no email. ⛔ Mismatched passwords and weak passwords are refused. ⛔ A used, cancelled (newer link asked), expired or made-up link shows "This link no longer works". ⛔ At most 3 emails per person per hour; the per-IP limit answers 429. ⛔ Without email settings the page says "Ask your admin".
- ✅ A reset signs the person out everywhere, clears a lockout, keeps two-step sign-in on, sends a "password changed" email and is in the audit log. Only a hash of the token is stored; names in the email are escaped.
- ✅ Admin sets Expenses access on the People page (No access / Can view / Can edit); new people get the role default; admin rows are locked to Can edit.
- ✅ A "Can view" person sees the sheet with a "View only" chip, opens entries read-only and downloads the PDF. ⛔ They have no add, import, edit, delete, receipt or fund buttons, and the API refuses every change (403, "You can view expenses but not change them"). ⛔ Members without access see no link and a page explaining how to get access.
- Fixed while testing: the Expenses page printed the word "null" when one fund was selected (a regression check is now in the test).

### Release 3: expenses / petty cash (`expenses.spec.js`, all 6 profiles)
- ✅ Manager adds cash received and an expense; balance, spent and running balance update; the category chart draws; editing keeps a history line ("amount Rs 1,250 → Rs 1,500"); remove → balance goes back → Undo restores it.
- ✅ Import of a cash-book CSV: the balance check says "matches your sheet", the totals row is listed as not imported, the right fund is picked, 3 entries are added and the internet bill is filed under Internet.
- ⛔ Importing the same file again finds every row "already in Opsly" and the Import button stays off. ⛔ A file without expense headings shows "No expense table found".
- ⛔ The form refuses an empty amount and details; a stale edit gets 409 and keeps the saved amount; a negative amount gets 400; an overspent fund is flagged "Overspent".
- ✅ A receipt photo is attached. ⛔ A file that only pretends to be a PNG is refused.
- ✅ CSV, Excel and PDF export with a running balance column (CSV checked cell by cell; the PDF is read back in a unit test: summary, categories, first and last entry, no blank pages). ⛔ Unknown format or "From" after "To" → 400; unknown fund → 404.
- Fixed while adding the PDF: the page-number footer pushed every PDF page onto an extra blank page (also in the task PDF export).
- ⛔ Members don't see Expenses in the menu, see "Managers and admins only", and get 403 from the API.
- Accessibility (axe, light and dark) now also covers the Expenses and Reports pages on every device. This found two issues, both fixed: an empty-state button without a name, and chart bars with a label but no role.
- Checked by hand with the owner's real petty cash file (kept private, not committed): every table's balance matched the sheet, and a second import added nothing.

### Release 7: employees and IT assets (`people-assets.spec.js`, `tests/unit/people-assets.test.js`)
- ✅ Add an employee with the form, tick onboarding, hand an asset over, transfer it and take it back; the history shows each step.
- ✅ Reports and exports (inventory, assignments, warranty, handovers) in Excel, PDF and CSV.
- ✅ Employees see "Equipment with you" on Home and can open only their own assets.
- ⛔ A duplicate asset ID or serial number is refused; an asset that is with someone can't be deleted; members get 403 on employees and assets.

### Release 8: dashboard (`dashboard.spec.js`, `tests/unit/dashboard.test.js`)
- ✅ Tiles, "Needs attention", weekly chart, status, spending, coming up and activity; each attention link opens the matching filtered list.
- ⛔ Members are refused; spending is hidden from managers without Expenses access.

### Release 9: Super Admin, login history, devices (`security.spec.js`, `tests/unit/security-roles.test.js`)
- ✅ Super Admin gives and removes Super Admin; the Security page shows sign-ins, failed attempts and locked accounts; Unlock works; login history filters and exports.
- ✅ Settings lists your signed-in devices; sign out one or all others.
- ⛔ A normal admin can't add, change, reset or unlock an admin; the last Super Admin can't be removed; you can't sign out someone else's session from your own list.

### Release 10: office tools (`office.spec.js`, `tests/unit/office.test.js`)
- ✅ An employee reports a problem; a manager starts it, comments and closes it with a cost; the employee sees it done with the history.
- ✅ Supplies: opening stock, received, issued, counted; low-stock flag; the history explains every number.
- ✅ Bills: overdue and due-soon totals, mark paid and undo; view-only Expenses access can see but not change bills.
- ✅ Announcements show on Home and stay dismissed after a reload; expired ones drop off.
- ⛔ Empty request, zero bill amount, wrong month, duplicate vendor or supply, issuing more than in stock, a count with no reason, and paying twice are all refused. Employees can't open others' requests, supplies, vendors or post notices. History and stock movements can't be edited, even in the database.

### Release 22: minimal calendar, daily and custom-date reports (`report-range.test.js`, `reports.spec.js`, `features.spec.js`)
- ✅ One day counts only that day in the viewer's time zone (a task finished at 02:00 in Karachi counts on that local day); a range gives one bar per day; 30 days is daily, 90 days weekly; the finished list marks late ones; the CSV is named after the dates.
- ✅ Page: Today names the day and lists what was finished; Yesterday doesn't include today's; custom 7 days gives 7 daily columns and the download uses the dates.
- ✅ Calendar: each task line has its priority dot, its time in the tooltip, and the year sits in grey; axe passes in light and dark.
- ⛔ API refuses a missing date, From after To, over a year, a bad time zone, an invalid date. Page refuses From after To and an empty date. Month cells show no times, count badges or busy-day shading.

### Release 21: Remove everything, including accounts (`clear-data.test.js`, `clear-data.spec.js`)
- ✅ Full reset empties users, sessions, data, options and the audit log; data id kept; backup saved; audit log starts with `system.factory_reset` and is append-only again; the old session gets 401; setup with the code (any case, spaces instead of dashes) works, then the status says no setup is needed.
- ✅ Settings window: the tick shows the warning and turns the button into "Delete everything"; after the reset the code stays on screen until "Go to setup". The setup screen shows and sends the code.
- ⛔ Wrong password → nothing removed; setup with no code or a wrong code → 403 and no account; the code works once only (then 409); a normal new install has no code field and needs no code.

### Release 20: Start fresh (`tests/unit/clear-data.test.js`, `clear-data.spec.js`)
- ✅ Super Admin clears tasks, expenses, employees, assets and office data with its history; both accounts still sign in; audit log grows (with `system.data_cleared`); history tables are append-only again afterwards; the `.before-clear-` backup holds the old tasks.
- ✅ Settings card and window say what goes and what stays; Cancel closes it.
- ⛔ Empty or wrong password → field error, nothing cleared; a normal admin, a manager and a member get 403 (and don't see the card); signed out → 401.

### Release 19: Trash Delete / Cancel (`tasks.spec.js`)
- ✅ "Delete forever" opens one window naming the task with Delete and Cancel and no text box; Delete removes it and the purge is in the audit log.
- ⛔ Cancel keeps the task in Trash. (API tests unchanged: a live task cannot be purged; non-admins are refused.)

### Release 18: change who has an asset from Edit details (`people-assets.spec.js`)
- ✅ Asset with Ali → Edit details → With: Bina → saved, now with Bina, history says Transferred; → With: Nobody → back in stock, every handover closed. The button reads "Give to someone else".
- ⛔ Editing other details without changing the person makes no new handover; an asset under repair has no "With" field.

### Release 17: two-step sign-in QR (`twofa.spec.js`, `tests/unit/totp.test.js`, `tests/unit/system.test.js`)
- ✅ QR at least 240 px (fills narrow phones), crisp, ≤ 41 squares, "Show bigger" grows it, and turning on still works afterwards. Screenshot decode: new QR still reads at 35% size with blur (old one did not). Setup accepts a code from a phone clock 1 minute ahead.
- ⛔ A code 2 minutes off is refused at setup; an oversized QR text is refused; "Show bigger" is hidden on narrow phones.

### Release 16: monthly opening and closing balances (`finance-extras.spec.js`, `tests/unit/expense-balances.test.js`)
- ✅ Nov: opening 0, +5,000, −1,000, closing 4,000 → Dec (no entries) 4,000 → 4,000 → Jan opening 4,000. Tiles show the chosen month's opening and closing; a whole year lists its months; clicking a month opens it with the same figures. Excel export has a "Monthly balances" sheet with the same numbers.
- ⛔ An overspent month shows a minus closing balance, flagged; removed entries and other funds never count; no entries → no table; All time hides the opening/closing tiles; no future months; From after To refused.

### Release 15: CEO (view only), new logins, access-request notices (`ceo-and-logins.spec.js`, `tests/unit/ceo-logins-requests.test.js`)
- ✅ Admin adds a CEO in People; the sign-in message (link, email, password) is ready to copy; the CEO signs in on another device with a pasted password (trailing space), lands on the Dashboard with a "View only" note, no add buttons, and opens Dashboard, Assets, Employees and Reports. API: the CEO reads tasks, dashboard, assets, employees, expenses and supplies; own password change and mark-as-read work. Admin can switch CEO ↔ manager (signs them out).
- ⛔ The CEO cannot complete, create, edit or delete tasks, add assets or expenses, or add people, even calling the API directly (403, audited); the task is unchanged; admin pages stay closed; role "ceo" is invalid.
- ✅ Sign-in accepts pasted passwords with spaces, new lines, invisible characters or smart dashes. ⛔ Wrong case, missing characters and spaces instead of dashes are still refused and counted.
- ✅ Access requests reach the bell: new, asked again, and from an email that already has an account (with "Reset password" advice); click opens People. ⛔ Repeats within an hour give one notice; bot sign-ups none.
- Database v13 → v14 upgrade checked on a file copy: column added, data kept, `before-v14` backup written.

### Change: "Keep me signed in" off by default
- Unticked: the sign-in cookie lasts only until the browser closes (server limits 2 h idle / 12 h stay). Ticked: 30 days.
- ✅ `home.spec.js`: the box starts unticked, gives a browser-session cookie, and a reopened browser shows the sign-in page. Ticking it gives a 30-day cookie that survives a reopened browser. Unit: no Max-Age unless `remember: true`. Full run: 1124 passed, 1 known test-data fluke (tasks Undo, iPhone SE).

### Fix: "⋯" menu inside windows (asset Edit details)
- Bug: inside the asset window, the "⋯" menu opened behind the window, so "Edit details" (and Mark damaged / Retire / Remove) could not be clicked. Escape also closed the whole window and left the menu behind.
- Fix: menus now open above windows, and Escape closes only the menu. This applies to every "⋯" menu in a window or side panel.
- ✅ `people-assets.spec.js`: ⋯ → Edit details opens the form, the brand change saves. ⛔ Cancel changes nothing; Escape closes only the menu. The test was confirmed to fail with the old setting. Full run: 1118 passed, 1 known test-data fluke (tasks Undo on iPhone SE; passes alone).

### Release 14: import every file type (`import-formats.spec.js`, `tests/unit/import-formats.test.js`)
- ✅ Real files made with LibreOffice: `.xls`, `.ods`, Excel 2003 XML → the same table with real dates; `.doc`, `.rtf`, `.odt`, `.html`, `.pptx` lists → tasks (headings skipped where marked); tables in `.doc`/`.html` → table imports; generic XML, `.eml`, UTF-16, Excel "Unicode text", Windows-1252 and other text files. Expenses import reads `.xls` and `.ods` cash books. The import page imports an `.xls`, a `.doc` and a `.pptx` end to end; the duplicate check still works.
- ⛔ Photos, archives, programs, Apple files, Outlook `.msg`, old `.ppt`, damaged or fake `.xls`/`.doc`, binary junk, XML without records refused with a clear message; a plain list with commas never becomes a table; Expenses refuses images and fake spreadsheets.

### Release 13: final audit (`asset-repairs.spec.js`, `finance-extras.spec.js`, `tests/unit/bill-files-years.test.js`)
- ✅ Repairs: send for repair → under repair → finish with cost and result → available; history has both steps. Warranty filters "ends in 30 days" and "expired" show the right equipment.
- ✅ Bill invoices: add PDF/photo, count on the bill, download, remove and restore (row kept). Yearly expense summary: totals per year, a year's opening balance and month-by-month totals; export follows the year.
- ✅ Backup with files: one .zip with the database and every uploaded file; audited.
- ⛔ Repair without a description, finishing twice, members logging repairs; wrong file types, fake images, files on a removed bill, view-only or no Expenses access adding/removing; reversed year dates; managers and signed-out visitors downloading the files backup.

### Release 12: bell alerts (`alerts.spec.js`, `tests/unit/alerts.test.js`)
- ✅ Warranties: one alert at 30 days, at 7 days and when ended; several become one message; never repeated.
- ✅ Low stock: told straight after the stock change; not repeated while low; told again after a restock runs low.
- ✅ Bills: 3 days before, on the day, overdue; people with view or edit Expenses access get them; the alert opens Office → Bills.
- ⛔ Members, and managers without Expenses access, get no bill alerts; retired equipment and paid bills are never announced; switched-off types send nothing; only admins change the switches; bad values refused; the alert log can't be changed or deleted.

### Release 11: automatic reports (`auto-reports.spec.js`, `tests/unit/auto-reports.test.js`)
- ✅ Periods: daily = yesterday, weekly = last Monday–Sunday, monthly = last month, in the office time zone, including daylight saving; next run time.
- ✅ Turning a report on makes the latest one at once; each scheduled period is made once, even when checked repeatedly; switching off stops it.
- ✅ The report counts tasks, petty cash, bills, requests, equipment, stock and people correctly; PDF and Excel (several sheets, numbers kept as numbers) download; the dashboard lists it; the bell says it is ready; email with a PDF goes to each recipient when SMTP is set.
- ⛔ Members are refused; managers can't schedule or make reports; bad hour, weekday, day, time zone, recipients, dates (wrong order, over a year, future, impossible date) and stale versions are refused; managers without Expenses access never see money parts (list, view, Excel, email); saved reports can't be changed or deleted in the database; a hidden scheduled report is not made again.

### Unit tests (`tests/unit/core.test.js`, `tests/unit/import-export.test.js`, `tests/unit/totp.test.js`, `tests/unit/workflow.test.js`, `tests/unit/expenses.test.js`)
- Authenticator codes match the official RFC 6238 / RFC 4226 test values; ±1 step drift; replay refused; backup codes are unique and hashed.
- File names are cleaned (no folders or control characters) and file content must match its type.
- New repeat rules (every weekday, every 2 weeks, every 3 months, yearly with Feb 29), quick-add times ("at 3pm").
- Import parsing: dates in many formats (and rejection of 31/02), times, durations, CSV delimiters and formula prefixes, header guessing, row normalising with errors and warnings, text files, refused file types.
- **Every export format re-imports to the same tasks** (CSV, Excel, JSON and PDF exactly, including time, checklist and assignee).
- Quick-add parser: relative and absolute dates, rolling into next year, invalid dates, priority, labels, @person, repeat, and making sure ordinary words aren't mistaken for dates.
- Repeating dates across month ends (Jan 31 → Feb 28/29) and leap years.
- CSV escaping, input clean-up, password policy and hashing.
- **The audit log and history can't be updated or deleted** (database rules).
- Cash-book reader: side-by-side tables, titles, opening "Balance" rows, skipped rows with reasons, balance mismatch with its row number, text dates and amounts with commas; category guesses for real petty cash lines; import plan adds everything once and nothing on the second run; identical rows are not merged; expense validation refuses 0, negative, fractions of a paisa, too large, bad date, empty details, unknown category or method; expense history is append-only.
- **Data survives a server restart** (the SQLite file is durable, and sessions survive too).

## Defects found by QA and fixed

| # | Severity | Defect | Fix |
|---|---|---|---|
| 1 | **High** | In the new-task form, the cursor jumped back to the title box after any redraw (for example after tapping "Assign to me"). The next Enter created the task early with half the fields missing. It was found as an intermittent test failure and traced with a log of every task write. | The title box is focused only when the panel first opens. |
| 2 | **High** | After the session expired mid-edit and the user signed in again, the task panel didn't reopen, so the draft wasn't offered. | Ending the session closes the panel but keeps the draft, so it's offered again after sign-in. |
| 3 | Medium | Signing in while an old session was still valid was refused (403, security token). | Signing in and first-run setup start a new session, so they no longer need the old session's token. They're still protected by the JSON-only and same-origin checks. |
| 4 | Medium | The Settings page scrolled sideways on 320 px phones. | The page now uses a layout that can shrink, and the profile row wraps. |
| 5 | Medium (accessibility) | Labels in pop-up forms weren't linked to their inputs, so screen readers couldn't name the fields. | A shared field helper now links each label to its input. |
| 6 | Medium (accessibility) | Low colour contrast: grey text on the calendar day headers, faded completed tasks on the calendar, and footnote text over the amber circle on the sign-in page. | Darker grey text, no fading, and the amber circle moved. |
| 7 | Low (accessibility) | Invalid screen-reader roles on the calendar. Avatars had a label but no role. | Fixed both. |
| 8 | Low | The top-bar search button had the same name as the search box. | Renamed it "Open search". |
| 9 | Low | Home didn't refresh after a quick add. | Home now refreshes when tasks change. |
| 10 | Low | The strict security policy blocked inline styles. | Styles are applied through script instead, so the policy stays strict. |
| 11 | **High** | Adding a member failed with a password error and no hint why. | The password box is filled with a strong generated password, with New/Copy buttons and a live checklist of the rules; the form checks before sending. |
| 12 | **High** (data loss) | Importing a text file that mixed plain bullet lines with "Title: … / Due: …" blocks dropped the first lines. | Plain lines next to keyed blocks are now imported as tasks too; unit test added. |
| 13 | Medium | A "Progress %" column was matched to Status on import. | Columns with % or "percent" are never auto-matched. |
| 14 | Medium | Phones: the new select checkbox squeezed task rows into a narrow column. | Fixed the row layout for phones. |
| 15 | Medium | Laptop 1280: the board scrolled sideways, and the week view was squeezed by the side tray. | Narrower board columns; the "No due date" tray moves below the calendar under 1360 px. |
| 16 | Low | Task form: fields next to a hint stretched out of line. | Fields align to the top. |
| 17 | Medium | iPhone SE: with four tabs (Details, Comments, Files, History) the last tab was cut off. | Tabs are tighter on small screens, scroll sideways, and the active tab scrolls into view. |
| 18 | Medium | Reports: bar-chart text shrank to ~9 px on half-width cards, and the y-axis showed rounded labels (3, 8). | Charts are drawn at the card's real width and redraw on resize; axis steps are whole numbers. |
| 19 | Low | Reports: the sub-line on the indigo "Completed" tile was unreadable. | It now uses the tile's text colour. |
| 22 | Design | New brand colours: Electric blue + Lime (from the owner's reference). Bright lime fails contrast as text or thin lines on white, so it is used as a fill under dark text; green text and lines use deeper lime shades. All contrast pairs checked (text ≥ 4.5:1, lines ≥ 3:1). | Theme tokens, app icon, sign-in page, charts and PDF/Word/Excel exports updated. |
| 21 | Medium (accessibility) | Dark mode: the "+N more" link on the busiest calendar day had too little contrast (found by the axe check once more tasks were on one day). | It uses the stronger secondary text colour. |
| 23 | **High** (data loss) | Live site: the database was inside the app folder, so a redeploy showed the first-admin setup again (2026-12-31). | Data is always kept in `~/asmin-data/`, daily backups, rescue of an older copy, and a public `data.id` to check after deploys. |
| 24 | Medium | Data storage card counted a table that doesn't exist (`expense_entries`), so expenses showed 0. | Counts the `expenses` table; unit test added. |
| 25 | Medium | Detail windows stayed open after moving to another page. | They close on navigation. |
| 26 | Medium (accessibility) | Escape stopped closing a detail window after switching tabs (focus was lost). | The selected tab keeps focus after a redraw. |
| 27 | Low | Phones: chart date labels overlapped. | Labels are spaced from the newest date. |
| 28 | Medium (security) | Login history called an unknown email "Wrong password", and the setup sign-in was missing. | Shows "No such account"; setup is listed. |
| 29 | Low | Phones: the announcement's "Got it" button dropped below the text. | The button stays on the right. |
| 30 | Medium (accessibility) | A window without form fields (report view) didn't close with Escape: focus stayed on the page behind. | Such windows take focus themselves; applies to every window. |
| 20 | Low (safety) | Upgrading to schema v3 made no backup copy (it only adds columns, but a copy costs little). | A `before-v3` backup is written once when tasks exist. |

## Known limitations / next steps
- Real WebKit (Safari) and Firefox weren't tested (not installed here), so iPhone and iPad results come from emulation on Chromium.
- Not yet implemented, from the PRD: SSO/SCIM, passkeys, email notifications, offline editing with a sync queue (drafts are already kept on the device), multi-step approval chains.
- The audit log can be exported but has no retention screen. The JSON backup covers tasks; files live in the `attachments/` folder next to the database and must be backed up with it.
- Import reads text from PDFs; scanned (image-only) PDFs need OCR first. Old `.xls`/`.doc` files must be saved as `.xlsx`/`.docx`.
- Reminders appear in the in-app bell only (no email or push yet).
- Office tools: paying a bill doesn't create an Expenses entry yet; no recurring bills, purchase orders or photos on requests; meetings and events use tasks and the calendar.
