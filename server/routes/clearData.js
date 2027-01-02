// "Start fresh": the Super Admin clears the company's work data in one step (the owner asked for this
// after trying Opsly with made-up data).
// - POST /api/system/clear-data (Super Admin, own password): first a full copy of the database
//   (VACUUM INTO `<db>.before-clear-<time>.bak`) and the uploaded files folder is moved aside
//   (`attachments.before-clear-<time>`), so nothing is lost; then, in one transaction, tasks,
//   expenses, employees and assets, office tools, saved reports and bell notifications are cleared,
//   together with their history (ids are reused, so old history must not stay behind to attach itself
//   to new records).
// - Kept: people accounts and sign-ins, settings, custom options, report schedules, access requests
//   and the audit log, which gets a record of the clear-out (it is never cleared).
import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from '../tasks.js';
import { verifyPassword } from '../security.js';

// Children before parents (foreign keys are on).
export const CLEAR_GROUPS = {
  tasks: ['comments', 'attachments', 'approvals', 'task_history', 'tasks', 'custom_templates'],
  expenses: ['expense_receipts', 'expense_history', 'expenses', 'cash_funds'],
  assets: ['asset_assignments', 'asset_maintenance', 'asset_history', 'assets', 'employee_checklist', 'employee_files', 'employee_history', 'employees'],
  office: ['announcement_reads', 'announcements', 'office_request_history', 'office_requests', 'supply_movements', 'supplies', 'bill_files', 'bills', 'vendors', 'report_runs', 'notifications', 'alert_log'],
};

export function mountClearData(app, { db, audit, wrap, requireAuth, dbPath, filesDir, now }) {
  app.post('/api/system/clear-data', requireAuth, wrap((req, res) => {
    if (!(req.user.super_admin && req.user.role === 'admin')) {
      audit(req, 'access.denied', req.originalUrl, { method: req.method, needs: 'super_admin' });
      throw new HttpError(403, 'Only the Super Admin can clear the company data.');
    }
    if (typeof req.body?.password !== 'string' || !verifyPassword(req.body.password, req.user.password_hash)) {
      audit(req, 'system.clear_refused', null, { reason: 'wrong_password' });
      throw new HttpError(400, 'Your password is not right.', { field: 'password' });
    }
    const stamp = new Date(now()).toISOString().replace(/[:.]/g, '-');
    // 1. A full copy of the database, next to it (outside the app folder).
    let backup = null;
    if (dbPath !== ':memory:') {
      backup = `${path.resolve(dbPath)}.before-clear-${stamp}.bak`;
      db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
    }
    // 2. Clear everything in one transaction. The append-only triggers on the history tables are
    //    taken off for this one transaction and put back exactly as they were before it ends.
    const tables = Object.values(CLEAR_GROUPS).flat();
    const triggers = db.prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name IN (${tables.map(() => '?').join(',')})`).all(...tables);
    const counts = {};
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const t of triggers) db.exec(`DROP TRIGGER "${t.name.replace(/"/g, '""')}"`);
      for (const table of tables) counts[table] = Number(db.prepare(`DELETE FROM ${table}`).run().changes);
      for (const t of triggers) db.exec(t.sql);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    // 3. Uploaded files (task files, receipts, invoices, employee documents) move aside, not deleted.
    let filesMovedTo = null;
    try {
      if (filesDir && fs.existsSync(filesDir) && fs.readdirSync(filesDir).length) {
        filesMovedTo = `${filesDir}.before-clear-${stamp}`;
        fs.renameSync(filesDir, filesMovedTo);
        fs.mkdirSync(filesDir, { recursive: true });
      }
    } catch (err) {
      console.error(`Clear data: could not move the files folder aside: ${err.message}`);
    }
    const removed = Object.values(counts).reduce((a, n) => a + n, 0);
    audit(req, 'system.data_cleared', null, { removed, counts, backup: backup && path.basename(backup), files: filesMovedTo && path.basename(filesMovedTo) });
    res.json({
      ok: true, removed,
      summary: {
        tasks: counts.tasks, expenses: counts.expenses, funds: counts.cash_funds, employees: counts.employees, assets: counts.assets,
        requests: counts.office_requests, supplies: counts.supplies, bills: counts.bills, reports: counts.report_runs,
      },
      backup: backup && path.basename(backup),
    });
  }));
}
