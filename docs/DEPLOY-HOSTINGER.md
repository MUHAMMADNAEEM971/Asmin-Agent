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
