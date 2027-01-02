# Opsly: audit, fixes and improvements (final report)

> **Update (release 15):** new **CEO (view only)** role; new logins come with a ready-to-send sign-in message and pasted passwords work; every access request shows in the admins' bell.
>
> **Update (release 14):** import reads almost every file type (old Excel and Word, OpenDocument, PowerPoint, RTF, HTML, XML, email, any text encoding), for tasks and for expenses; clear messages for photos, archives and programs.
>
> **Final audit (release 13, 2027-01-01):** all six areas checked against the original brief. Fixed: invoice files on bills, the yearly expense summary, and a database-plus-files backup (daily backups had no uploaded files); added browser tests for finishing repairs and warranty filters. Still not built (deferred by the owner): meeting and event scheduling, parked on branch `claude/ecstatic-wright-fkovf1`. Tests: unit 110/110, end-to-end 1089 passed, 0 failed.
>
> **Update (release 12):** bell alerts for warranties ending, low stock and bills due (once per stage, grouped, switchable in Settings). Tests: unit 105/105, end-to-end 1035 passed, 0 failed.
>
> **Update (release 11):** automatic Daily, Weekly and Monthly admin reports are now built: schedule, bell and dashboard notices, PDF and Excel, optional email. See `docs/HANDOFF.md` and `docs/QA-REPORT.md`. Tests: unit 101/101, end-to-end 1011 passed, 0 failed.

**Date:** 2027-01-01 · **Live:** https://hardy-yellow-otter-16.hostingersite.com (build `bec901add446`) · **Code:** `MUHAMMADNAEEM971/Asmin-Agent`, branch `claude/admin-task-manager-prd`, deployed to `MUHAMMADNAEEM971/admin-app` `main`.

This closes the full audit request. Every item was built into the real app: no mock-ups, and no sample data was added to your live database. Each part was tested before it was deployed.

## 1. Status by priority

| # | Area you asked for | Status | What was done |
|---|---|---|---|
| 1 | **Admin account kept after updates (critical)** | ✅ Fixed and checked live | The cause: the database sat inside the app folder, which Hostinger replaces on every deploy. It now always lives in `~/asmin-data/asmin.db`. An older copy is rescued if one is found. Backups are made daily and before every upgrade. A public `data.id` lets anyone check that the data survived. Across 5 deploys since the fix, the id stayed `dd850a890545` and the setup screen never came back. |
| 2 | Dashboard | ✅ Live | New Dashboard page (managers and admins): tiles, a "Needs attention" list with links, weekly chart, status split, spending, coming up (14 days), recent activity and departments. |
| 3 | Tasks | ✅ Kept and improved | Nothing removed. The task form now has Due date and Start date side by side (Due time removed, as you asked). |
| 4 | Employee management | ✅ Live | Records, departments, managers, status, documents, onboarding and offboarding checklists, history, export. |
| 5 | IT assets and inventory | ✅ Live | Asset IDs, serial numbers, warranties, condition, handover, transfer and return with history, repairs with costs, four reports in Excel/PDF/CSV, and "Equipment with you" on each employee's Home. |
| 6 | Expenses and purchases | ✅ Mostly | Expenses and petty cash were already there (categories, receipts, import, export). Added: **vendors**, **utility bills** with due dates and paid status, and **purchase requests** (a request type in Office tools, with estimated and actual cost). |
| 7 | Office management | ✅ Mostly | **Office tools**: maintenance, IT, internet and utility requests; supplies with stock levels and low-stock alerts; vendors; announcements. Reminders: task reminders in the bell. **Meetings and events are not a separate module**: use tasks and the calendar. |
| 8 | Security and roles | ✅ Live | Super Admin (only they manage other admins; there's always at least one). Security page: sign-ins, failed attempts, locked accounts with Unlock, admins without two-step sign-in, login history export. Your own signed-in devices in Settings, with sign-out. The existing two-step sign-in, lockout and audit log stay. |
| 9 | UI/UX | ✅ | Every new page was checked on 6 screen sizes, with no sideways scrolling on the smallest phone (320 px). Plain wording, helpful empty screens, and clear error messages on the field that is wrong. Chart labels no longer overlap on phones. |
| 10 | Data integrity | ✅ | Database upgrades only add tables or columns, with a backup first. Deletes are soft and can be undone. Histories (tasks, assets, employees, requests, stock) can't be edited, even directly in the database. Edits carry a version, so two people can't overwrite each other. Stock can only change through recorded movements. A bill's paid status and paid date always match. |
| 11 | Testing | ✅ | Unit **97/97**. End-to-end **992 passed, 0 failed** on Desktop, Laptop, iPad, Pixel 7, iPhone 14 and iPhone SE. Every new feature has positive and negative tests. |

## 2. Releases shipped during the audit

| Release | Content | Database |
|---|---|---|
| Storage fix | Data kept outside the app folder, rescue, daily backups, `data.id` | — |
| 7 | Employees and IT assets | v8 |
| 8 | Admin dashboard | — |
| 9 | Super Admin, login history, signed-in devices | v9 |
| 10 | Office tools: requests, supplies, bills, vendors, announcements | v10 |

Details: `docs/HANDOFF.md` (design decisions), `docs/QA-REPORT.md` (every scenario and the defects found and fixed), `docs/DEPLOY-HOSTINGER.md` (hosting and backups).

## 3. What was checked, and what was not

Checked:
- Both full test suites before every deploy.
- Screenshots of every new page on laptop and phone, with no browser console errors.
- After each deploy, on the live site: the same data id, no setup screen, and new areas locked without sign-in (401).

**Not checked:**
- I did not sign in on the live site. I don't have, and never asked for, your password, so I haven't seen your real data through the app.
- Real Safari and Firefox weren't tested (only Chromium is available here). iPhone and iPad results come from Chromium set to those screen sizes.
- Password-reset emails weren't tested live, because SMTP is not set up on the host yet.

## 4. What needs your attention

1. **Sign in and look.** Open the live site, sign in, and check that your tasks and expenses are all there. Open Dashboard and Office tools once.
2. **You are the Super Admin.** The account that did the first setup has this role. Add a second admin you trust and make them Super Admin too (make them an admin on People, then ⋯ → Make Super Admin), so one lost phone or password can't lock everyone out.
3. **Turn on two-step sign-in for admins.** Do it for your own account first (Settings → Two-step sign-in) and keep the backup codes somewhere safe. Then require it for admins. The Security page lists admins without it.
4. **Set up email for "Forgot password?"** In hPanel → your Node app → Environment variables, add `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` and `APP_ORIGIN`, then redeploy. For Gmail, use an App password. Type the password only in hPanel, never in chat or GitHub. Steps: `docs/DEPLOY-HOSTINGER.md` §3.
5. **Keep your own backups off the server.** The server keeps 14 daily copies, but on the same machine. Once a week, download **Settings → Data storage → Download full database backup**. Also download the `~/asmin-data/attachments` folder with the File Manager; it holds task files, receipts and employee documents.
6. **Keep `DB_PATH=~/asmin-data/asmin.db`** in hPanel. Changing it would start an empty database.
7. **Enter your real office data.** Vendors, supplies, bills and employees start empty on purpose, because no sample data was added to your live database.
8. **Optional decision:** should I open a pull request to merge this work into `main` of the development repo? Nothing was merged there without your OK.

**No hosting or database access is needed from you for any of this.** Deploys go through GitHub. Items 4–6 are settings only you can change in hPanel.

## 5. Not built yet (good next steps)

- Paying a bill doesn't add an Expenses entry yet. Recurring bills, purchase orders with approval, and photos on requests are not built.
- No separate meetings or room-booking calendar (use tasks and the calendar).
- Email or push notifications (today they appear in the in-app bell).
- From the original PRD: single sign-on, passkeys, automation rules, custom fields, IP allowlist, multi-step approval chains.
