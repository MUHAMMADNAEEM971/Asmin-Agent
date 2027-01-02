# Deploy Opsly on Hostinger (Web App, from GitHub)

Opsly is an **Express (Node.js)** app, not Next.js. Hostinger's Web App hosting also runs Express, and detects it automatically, so no rewrite is needed.

You need a Hostinger plan that includes Node.js Web Apps (for example Business Web Hosting or a Cloud plan).

## 1. Import the repository

1. In hPanel go to **Websites → Add website → Web App** (Hostinger may label it "Node.js app").
2. Choose **Import Git repository**, connect your GitHub account and pick this repository and the `main` branch.
   If the **Entry file** box is empty, type `server/index.js`.
3. Hostinger redeploys automatically every time you push to that branch.

## 2. Build settings

| Setting | Value |
|---|---|
| Framework | Express (or "Other" if it is not detected) |
| Node.js version | **22.x** (24.x also works). Opsly needs Node 22.13 or newer, because it uses the SQLite built into Node. |
| Root directory | `/` (leave empty) |
| Install / build command | `npm install` (there is no build step) |
| Entry file | `server/index.js` |
| Start command (if asked) | `npm start` |

## 3. Environment variables

Add these in the app's **Environment variables** section:

| Name | Value | Why |
|---|---|---|
| `TRUST_PROXY` | `1` | Hostinger serves HTTPS through a proxy. This lets Opsly see the real visitor IP (for sign-in lockout and the audit log) and that the visit is HTTPS. |
| `COOKIE_SECURE` | `1` | Sign-in cookie is sent over HTTPS only. |
| `DB_PATH` | `~/asmin-data/asmin.db` | Stores the database in your home folder, **outside** the deployed code, so it survives redeploys. `~` means your home folder. The full path is printed in the app's log at startup. |

### Email for "Forgot password?" (optional, recommended)

Without these, Opsly works normally and "Forgot password?" tells people to ask their admin. With them, people reset their own password with a one-time link sent to the email the admin saved for them.

| Name | Value (example) | Notes |
|---|---|---|
| `SMTP_HOST` | `smtp.gmail.com` or `smtp.hostinger.com` | Your mail provider's SMTP server. |
| `SMTP_PORT` | `465` | 465 (SSL) works for both. Use 587 only if your provider says so. |
| `SMTP_USER` | `office.mail@gmail.com` | The mailbox that sends the emails. |
| `SMTP_PASS` | (the mailbox password or app password) | **Secret.** Type it only in hPanel. Never put it in GitHub or in a chat. |
| `MAIL_FROM` | `Opsly <office.mail@gmail.com>` | Optional. The sender name people see. |
| `APP_ORIGIN` | `https://hardy-yellow-otter-16.hostingersite.com` | The site address used in the emailed link. Set it, so a link can never point anywhere else. Change it if you move to your own domain. |

- **Gmail:** turn on 2-Step Verification in the Google account, then create an **App password** (Google Account → Security → App passwords) and use that 16-letter password as `SMTP_PASS`. Your normal Gmail password will not work.
- **Hostinger email:** needs a domain of your own with a Hostinger mailbox (for example `noreply@yourcompany.com`); use `smtp.hostinger.com`, port `465`, the full mailbox address and its password.
- After saving, redeploy. The runtime log shows `Password reset email: on (sending as …)`. If it says `off`, one of `SMTP_HOST`, `SMTP_USER` or `SMTP_PASS` is missing.
- Try it: sign out, press **Forgot password?**, enter your email. If no email arrives in a few minutes (check spam), the runtime log shows `Password reset email … failed:` with the reason (usually a wrong password or app password).

Do **not** set `PORT` or `HOST` yourself: Hostinger provides `PORT`, and when it does, Opsly listens on all interfaces. (Opsly also accepts a socket path in `PORT`, which some hosts use.)

## 4. First visit

Open your site's address straight away and create the **owner (admin)** account. Until you do, anyone who opens the site first could claim it.

## 5. Check that your data survives a redeploy

On 2026-12-23 the live site lost its data on a redeploy: the runtime log said `Opsly database: (default in the data folder)`, so `DB_PATH` had not reached the app and the database was inside the app folder (`hbuilds`), which Hostinger rebuilds on every deploy. Since that fix, when the host gives a `PORT` and `DB_PATH` is missing, Opsly stores the data in `~/asmin-data/asmin.db` by itself, and the log says `(DB_PATH not set; using the home folder so updates keep the data)`. If the data is ever inside the app folder, the log prints a WARNING and admins see a blue banner in the app.

Check it once after each change to hosting settings:

1. Create a test task.
2. In hPanel, click **Redeploy** (or push any small change to `main`).
3. Sign in again. The task must still be there.

If it is gone, check `DB_PATH` is set to `~/asmin-data/asmin.db`, then look at the runtime log for the line `Opsly database: ...` to see where the file is.

## 6. Backups

- Download the `.db` file **and the `attachments` folder** from the `DB_PATH` folder (`~/asmin-data/`) with the File Manager, on a schedule. Files added to tasks are stored in that folder, not inside the database.
- Or use **Settings → Backup & export** in Opsly (all formats, plus a full JSON backup including the trash).

## Troubleshooting

| Symptom | Fix |
|---|---|
| Build fails with `No such built-in module: node:sqlite` | Node version is too old. Select 22.x or 24.x. |
| "Cross-origin request blocked" when saving | Set `TRUST_PROXY=1`. If you use a custom domain and it still fails, also set `APP_ORIGIN=https://your-domain.com`. |
| You are signed out after every click | `COOKIE_SECURE=1` on a site opened over plain `http://`. Open it with `https://`. |
| Data lost after a deploy | See step 5. |


## Updating to the Opsly release

The app was renamed from Asmin to Opsly. Keep `DB_PATH=~/asmin-data/asmin.db` as it is: the folder name doesn't matter, and changing it would start an empty database. On the first start the database is upgraded (schema v2); a backup copy `asmin.db.before-v2-<time>.bak` is written next to it first, when it already has tasks.


## Updating to release 2 (two-step sign-in, files, approvals, reports)

Nothing to change in hPanel: keep the same environment variables, including `DB_PATH=~/asmin-data/asmin.db`.

- On the first start the database is upgraded to version 3. It only adds new columns and tables; a copy `asmin.db.before-v3-<time>.bak` is saved next to it first.
- Files added to tasks go into `~/asmin-data/attachments/`, outside the app folder, so a redeploy keeps them.
- Two-step sign-in is optional until an admin turns on the rule in **Settings → Two-step sign-in**. Turn it on for your own account first. If someone loses their phone and their backup codes, an admin resets it on the **People** page.
- If **you** (the only admin) lose your phone and backup codes, there is no other admin to reset you. Keep your backup codes safe, or add a second admin.


## Updating to release 3 (Expenses)

Nothing to change in hPanel: keep the same environment variables, including `DB_PATH=~/asmin-data/asmin.db`.

- On the first start the database is upgraded to version 4. It only adds new tables; a copy `asmin.db.before-v4-<time>.bak` is saved next to it first.
- Receipt photos go into `~/asmin-data/attachments/receipts/`. Back that folder up with the database.
- To bring in your petty cash book: open **Expenses → Import**, choose the Excel file, check that each table says "Balance matches your sheet" and goes into the right fund, then press **Import**. Importing the same file again adds nothing.


## Updating to release 4 (Forgot password by email, view-only Expenses)

- On the first start the database is upgraded to version 5. It only adds a table (`password_resets`) and a column (`users.expense_access`); a copy `asmin.db.before-v5-<time>.bak` is saved next to it first.
- To turn on "Forgot password?" by email, add the `SMTP_*` and `APP_ORIGIN` variables above and redeploy.
- **People** page: the new **Expenses** column sets each person's access: *No access*, *Can view* (sees the sheet, charts, receipts and downloads, cannot change anything) or *Can edit*. Admins always edit. Existing managers keep *Can edit*; existing members have *No access* until you change it.

## Updating to release 5 (Request access)

- On the first start the database is upgraded to version 6 (adds the `access_requests` table; a `.before-v6-` backup is saved first).
- The sign-in page now shows **Request access**. Requests appear at the top of **People**, and you get a notification (plus an email when the `SMTP_*` settings are on). Approve to create the account, or Reject. To hide the button, untick *Show "Request access" on the sign-in page* on the People page.

## Updating to release 6 (new Home, stay signed in)

- The database is upgraded to version 7 (adds `sessions.remember`; a `.before-v7-` backup is saved first).
- After this update people who tick "Keep me signed in" (off by default) stay signed in for 30 days, including across updates.
- **Check that updates keep your data:** Settings → **Data storage** (admins). "Server starts with this data" goes up by one after every update. If it shows 1 after an update, the update replaced the database: set `DB_PATH=~/asmin-data/asmin.db` in Environment variables and send the runtime log line `Opsly database: …` to your developer.

## Updating to releases 7–10 (employees, assets, dashboard, Super Admin, office tools)

Nothing to change in hPanel: keep the same environment variables, including `DB_PATH=~/asmin-data/asmin.db`.

- The database goes up to version 10. Each step only adds tables or columns, and a `.before-v<N>-` copy is saved next to it first.
- Employee documents are stored in `~/asmin-data/attachments/employee-files/`. Back up the whole `attachments` folder with the database.
- The account that did the first setup becomes **Super Admin**. Only a Super Admin can add, change, switch off or unlock other admins, so keep at least one other admin you trust, or keep your two-step backup codes safe.
- After the update, check that `/api/version` still shows the same `data.id` (the live id is in `docs/HANDOFF.md`).

## Updating to release 13 (final audit)

Nothing to change in hPanel. The database goes to version 13 (one new table for bill invoices; a `.before-v13-` copy is saved first).

- **Backups:** the daily backups hold the database only. Uploaded files (attachments, receipts, employee documents, bill invoices) live in `~/asmin-data/attachments`. Download **Settings → Data storage → Download database and uploaded files (.zip)** regularly, for example monthly, and keep it off the server.
- **To restore from the .zip:** stop the app, put `opsly.db` at `~/asmin-data/asmin.db` (rename the current file first) and copy the `attachments` folder to `~/asmin-data/attachments`, then start the app.

## Updating to release 12 (bell alerts)

Nothing to change in hPanel. The database goes to version 12 (one new table; a `.before-v12-` copy is saved first).

- Alerts are on by default. Right after the update, the first check sends one grouped bell message per type for anything already due (for example "4 bills need paying: …").
- An admin should open **Settings → Bell alerts** and change (or re-save) a switch once: that saves the office time zone, so "due tomorrow" counts in your local day. Until then dates use UTC (or the time zone of an automatic report schedule).

## Updating to release 11 (automatic reports)

Nothing to change in hPanel. The database goes to version 11 (two new tables; a `.before-v11-` copy is saved first).

- Switch the reports on in **Reports → Automatic reports**. Times use the time zone of the browser of the admin who saves the schedule.
- To also email the PDF, the `SMTP_*` settings (§3) must be set; set `APP_ORIGIN` too so the email links back to Opsly.
- Hostinger can pause a Node app that gets no visits. The scheduler checks every 5 minutes while the app runs and once right after it starts, so a report that fell due during a pause is made when the app is next opened, and the report shows when it was made.

## Why updates now show up without clearing the cache

Hostinger's web server serves `.js` and `.css` files straight from disk with "keep for 7 days", which ignores the app's own headers. So after an update, browsers kept the old code. The page now comes from the app (never cached) and loads its files from `/b/<build>/…`, a new address for every release. Old addresses still work but aren't cached.

## The "Set up Opsly appears again" bug: root cause and fix (2026-12-31)

**Cause.** Opsly only moved its database out of the app folder when the host passed a `PORT` setting. Hostinger runs Node apps behind LiteSpeed's runner, which does not have to set `PORT`. So whenever `DB_PATH` did not reach the app, the database was created in `data/` **inside the app folder**, which Hostinger replaces on deploys. After such a deploy the app found zero accounts and showed the first-admin setup page. A test (`tests/unit/persistence.test.js`) reproduces this with the old code: first admin created, redeploy into a new build folder, `needsSetup = true`.

**Fix.**
- The database is always kept at `~/asmin-data/asmin.db` (or `DB_PATH`), whether or not `PORT` is set.
- On start, if that file has no accounts, Opsly looks for the newest Opsly database left inside this app folder or an older build folder next to it, and copies it in, with its attachments. The original is never changed or deleted. An empty database found in the safe place is renamed `asmin.db.empty-<time>.bak`, never deleted.
- A backup copy is saved every day in `~/asmin-data/backups/` (newest 14 kept), and before any database upgrade once accounts exist.
- Settings → Data storage (admins) has **Download full database backup**: one `.db` file with accounts, tasks, expenses, settings and history.
- `/api/version` shows a public `data.id` (a random name for the database, no paths or secrets), the number of starts, and whether storage is safe. After a deploy the `id` must be unchanged.

**To restore a backup:** stop the app in hPanel, put the `.db` file at `~/asmin-data/asmin.db` with the File Manager (rename the current file first, don't delete it), and start the app again.

