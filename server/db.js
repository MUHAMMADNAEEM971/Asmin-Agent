// Database layer: SQLite (built into Node >= 22.13), WAL mode, full fsync.
// Audit log and task history are append-only (enforced by triggers), so
// history can never be lost, even by an admin or a bug in the app code.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// DB_PATH from the environment: "~/" means the user's home folder (hosts like
// Hostinger don't expand it), and a relative path is resolved against the app folder.
export function resolveDbPath(value, appRoot) {
  if (!value || !value.trim()) return undefined;
  const v = value.trim();
  if (v === ':memory:') return v;
  if (v === '~' || v.startsWith('~/')) return path.join(os.homedir(), v.slice(1));
  return path.resolve(appRoot, v);
}

/**
 * Where the database lives when the server starts.
 * - DB_PATH set: use it.
 * - DB_PATH missing: always the home folder, ~/asmin-data/asmin.db, outside the app. Hosts like
 *   Hostinger rebuild the app folder on every deploy, so a database inside it is wiped by updates.
 *   This used to depend on the host passing PORT; Hostinger's LiteSpeed runner does not have to, so
 *   the data ended up in the app folder and the first-admin setup page came back (see storage.js).
 * - Only if the home folder is unknown or inside the app: the app's own data/ folder (not safe).
 * Returns { dbPath, persistent, note }.
 */
export function chooseDbPath({ env = process.env, appRoot, home = os.homedir() }) {
  const set = resolveDbPath(env.DB_PATH, appRoot);
  const inside = (p) => { const r = path.relative(path.resolve(appRoot), path.resolve(p)); return !r.startsWith('..') && !path.isAbsolute(r); };
  if (set) return { dbPath: set, persistent: set === ':memory:' ? false : !inside(set), note: 'from DB_PATH' };
  if (home && !inside(home)) {
    return { dbPath: path.join(home, 'asmin-data', 'asmin.db'), persistent: true, note: 'DB_PATH not set; using the home folder so updates keep the data' };
  }
  return { dbPath: undefined, persistent: false, note: 'default data/ folder inside the app' };
}

export const RECURRENCES = ['none', 'daily', 'weekdays', 'weekly', 'biweekly', 'monthly', 'quarterly', 'yearly'];
export const REMINDERS = ['none', 'at_due', '1h', '1d', '2d', '1w'];
const list = (a) => a.map((x) => `'${x}'`).join(',');
const TASK_COLUMNS = `
      id               INTEGER PRIMARY KEY,
      title            TEXT NOT NULL,
      description      TEXT NOT NULL DEFAULT '',
      status           TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','review','done')),
      priority         TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high','urgent')),
      category         TEXT NOT NULL DEFAULT 'general',
      start_date       TEXT,
      due_date         TEXT,
      due_time         TEXT,
      assignee_id      INTEGER REFERENCES users(id),
      created_by       INTEGER NOT NULL REFERENCES users(id),
      labels           TEXT NOT NULL DEFAULT '[]',
      checklist        TEXT NOT NULL DEFAULT '[]',
      recurrence       TEXT NOT NULL DEFAULT 'none' CHECK (recurrence IN (${list(RECURRENCES)})),
      reminder         TEXT NOT NULL DEFAULT 'none' CHECK (reminder IN (${list(REMINDERS)})),
      estimate_minutes INTEGER,
      spent_minutes    INTEGER NOT NULL DEFAULT 0,
      department       TEXT NOT NULL DEFAULT '',
      location         TEXT NOT NULL DEFAULT '',
      blocked_by       INTEGER,
      sla_start_minutes INTEGER,
      sla_done_minutes INTEGER,
      started_at       INTEGER,
      spawned_next_id  INTEGER,
      version          INTEGER NOT NULL DEFAULT 1,
      created_at       INTEGER NOT NULL,
      updated_at       INTEGER NOT NULL,
      completed_at     INTEGER,
      deleted_at       INTEGER,
      deleted_by       INTEGER`;

export function openDb(dbPath) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS users (
      id              INTEGER PRIMARY KEY,
      email           TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name            TEXT NOT NULL,
      password_hash   TEXT NOT NULL,
      role            TEXT NOT NULL CHECK (role IN ('admin','manager','member')),
      active          INTEGER NOT NULL DEFAULT 1,
      failed_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until    INTEGER NOT NULL DEFAULT 0,
      created_at      INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id),
      csrf       TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_seen  INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      ip         TEXT,
      user_agent TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

    CREATE TABLE IF NOT EXISTS tasks (${TASK_COLUMNS});
    CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON tasks(assignee_id);
    CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks(due_date);
    CREATE INDEX IF NOT EXISTS idx_tasks_deleted ON tasks(deleted_at);

    CREATE TABLE IF NOT EXISTS comments (
      id         INTEGER PRIMARY KEY,
      task_id    INTEGER NOT NULL,
      user_id    INTEGER NOT NULL REFERENCES users(id),
      body       TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_comments_task ON comments(task_id);

    -- No foreign key on purpose: history outlives a purged task.
    CREATE TABLE IF NOT EXISTS task_history (
      id         INTEGER PRIMARY KEY,
      task_id    INTEGER NOT NULL,
      user_id    INTEGER,
      action     TEXT NOT NULL,
      changes    TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_history_task ON task_history(task_id);

    CREATE TABLE IF NOT EXISTS audit_log (
      id         INTEGER PRIMARY KEY,
      user_id    INTEGER,
      user_email TEXT,
      action     TEXT NOT NULL,
      target     TEXT,
      details    TEXT NOT NULL DEFAULT '{}',
      ip         TEXT,
      user_agent TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at);

    -- Admin-managed dropdown values (custom categories, departments, locations).
    CREATE TABLE IF NOT EXISTS options (
      id         INTEGER PRIMARY KEY,
      kind       TEXT NOT NULL CHECK (kind IN ('category','department','location')),
      value      TEXT NOT NULL COLLATE NOCASE,
      label      TEXT NOT NULL,
      archived   INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER REFERENCES users(id),
      created_at INTEGER NOT NULL,
      UNIQUE (kind, value)
    );

    -- Team templates saved by users (built-in templates live in code).
    CREATE TABLE IF NOT EXISTS custom_templates (
      id         INTEGER PRIMARY KEY,
      data       TEXT NOT NULL,
      created_by INTEGER NOT NULL REFERENCES users(id),
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id         INTEGER PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id),
      task_id    INTEGER,
      kind       TEXT NOT NULL,
      message    TEXT NOT NULL,
      actor_id   INTEGER,
      created_at INTEGER NOT NULL,
      read_at    INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, id);

    -- Organisation-wide settings (e.g. who must use two-step sign-in).
    CREATE TABLE IF NOT EXISTS settings (
      key        TEXT PRIMARY KEY,
      value      TEXT NOT NULL,
      updated_by INTEGER,
      updated_at INTEGER NOT NULL
    );

    -- Files attached to tasks. The bytes live on disk next to the database; rows are never
    -- hard-deleted by the app (soft delete), so a removed file can be restored.
    CREATE TABLE IF NOT EXISTS attachments (
      id          INTEGER PRIMARY KEY,
      task_id     INTEGER NOT NULL,
      user_id     INTEGER NOT NULL REFERENCES users(id),
      filename    TEXT NOT NULL,
      mime        TEXT NOT NULL,
      size        INTEGER NOT NULL,
      storage_key TEXT NOT NULL UNIQUE,
      sha256      TEXT NOT NULL,
      created_at  INTEGER NOT NULL,
      deleted_at  INTEGER,
      deleted_by  INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_attachments_task ON attachments(task_id);

    -- Approval requests on tasks (purchase, leave, access...). One pending request per task.
    CREATE TABLE IF NOT EXISTS approvals (
      id            INTEGER PRIMARY KEY,
      task_id       INTEGER NOT NULL,
      requested_by  INTEGER NOT NULL REFERENCES users(id),
      approver_id   INTEGER NOT NULL REFERENCES users(id),
      status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
      note          TEXT NOT NULL DEFAULT '',
      decision_note TEXT NOT NULL DEFAULT '',
      created_at    INTEGER NOT NULL,
      decided_at    INTEGER,
      decided_by    INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_approvals_task ON approvals(task_id);
    CREATE INDEX IF NOT EXISTS idx_approvals_approver ON approvals(approver_id, status);

    -- Expenses (petty cash). Money moves in or out of a cash fund ("Office petty cash", "Lunch fund").
    -- Amounts are whole paisa/cents (integers). Rows are never hard-deleted (soft delete), every change
    -- is kept in expense_history (append-only), and edits use a version number like tasks.
    CREATE TABLE IF NOT EXISTS cash_funds (
      id          INTEGER PRIMARY KEY,
      name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
      created_by  INTEGER REFERENCES users(id),
      created_at  INTEGER NOT NULL,
      archived_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS expenses (
      id          INTEGER PRIMARY KEY,
      fund_id     INTEGER NOT NULL REFERENCES cash_funds(id),
      kind        TEXT NOT NULL CHECK (kind IN ('expense','received')),
      date        TEXT NOT NULL,
      details     TEXT NOT NULL,
      category    TEXT NOT NULL DEFAULT 'other',
      quantity    TEXT NOT NULL DEFAULT '',
      amount      INTEGER NOT NULL CHECK (amount > 0),
      vendor      TEXT NOT NULL DEFAULT '',
      method      TEXT NOT NULL DEFAULT '',
      note        TEXT NOT NULL DEFAULT '',
      source      TEXT NOT NULL DEFAULT '',
      created_by  INTEGER REFERENCES users(id),
      created_at  INTEGER NOT NULL,
      updated_at  INTEGER NOT NULL,
      version     INTEGER NOT NULL DEFAULT 1,
      deleted_at  INTEGER,
      deleted_by  INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_expenses_fund_date ON expenses(fund_id, date, id);
    CREATE TABLE IF NOT EXISTS expense_history (
      id          INTEGER PRIMARY KEY,
      expense_id  INTEGER NOT NULL,
      user_id     INTEGER,
      action      TEXT NOT NULL,
      changes     TEXT NOT NULL DEFAULT '{}',
      created_at  INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_expense_history ON expense_history(expense_id, id);
    CREATE TABLE IF NOT EXISTS expense_receipts (
      id          INTEGER PRIMARY KEY,
      expense_id  INTEGER NOT NULL,
      user_id     INTEGER NOT NULL REFERENCES users(id),
      filename    TEXT NOT NULL,
      mime        TEXT NOT NULL,
      size        INTEGER NOT NULL,
      storage_key TEXT NOT NULL UNIQUE,
      sha256      TEXT NOT NULL,
      created_at  INTEGER NOT NULL,
      deleted_at  INTEGER,
      deleted_by  INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_expense_receipts ON expense_receipts(expense_id);
    -- Password-reset links: only a hash of the token is kept; each works once and expires.
    CREATE TABLE IF NOT EXISTS password_resets (
      id          INTEGER PRIMARY KEY,
      user_id     INTEGER NOT NULL REFERENCES users(id),
      token_hash  TEXT NOT NULL UNIQUE,
      created_at  INTEGER NOT NULL,
      expires_at  INTEGER NOT NULL,
      used_at     INTEGER,
      ip          TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_password_resets_user ON password_resets(user_id, created_at);
    -- "Request access" from the sign-in page. Rows are kept after a decision (approved/rejected).
    CREATE TABLE IF NOT EXISTS access_requests (
      id          INTEGER PRIMARY KEY,
      name        TEXT NOT NULL,
      email       TEXT NOT NULL,
      note        TEXT NOT NULL DEFAULT '',
      status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
      created_at  INTEGER NOT NULL,
      decided_at  INTEGER,
      decided_by  INTEGER REFERENCES users(id),
      user_id     INTEGER REFERENCES users(id),
      ip          TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_access_requests ON access_requests(status, email);
    CREATE TRIGGER IF NOT EXISTS expense_history_no_update BEFORE UPDATE ON expense_history
      BEGIN SELECT RAISE(ABORT, 'expense history is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS expense_history_no_delete BEFORE DELETE ON expense_history
      BEGIN SELECT RAISE(ABORT, 'expense history is append-only'); END;

    CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_log
      BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_log
      BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS history_no_update BEFORE UPDATE ON task_history
      BEGIN SELECT RAISE(ABORT, 'task history is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS history_no_delete BEFORE DELETE ON task_history
      BEGIN SELECT RAISE(ABORT, 'task history is append-only'); END;
  `);
  migrate(db, dbPath);
  return db;
}

// Schema version 2 adds scheduling, effort, place and dependency fields to tasks
// and widens the repeat options. SQLite cannot change a CHECK constraint in place,
// so the tasks table is rebuilt inside one transaction, after a full backup copy.
// Version 4 adds the expenses tables (created above with CREATE TABLE IF NOT EXISTS).
// Version 6 adds access_requests ("Request access" on the sign-in page).
// Version 7 adds sessions.remember ("Keep me signed in").
// Version 8 adds employees (profiles, checklists, documents) and IT assets (assignments, repairs).
export const SCHEMA_VERSION = 13;
function migrate(db, dbPath) {
  const cols = db.prepare('PRAGMA table_info(tasks)').all().map((c) => c.name);
  const version = db.prepare('PRAGMA user_version').get().user_version;
  // A v2+ database moving to a newer version: keep a copy first (the v1 path below makes its own).
  // Note: the new tables above are created (empty) before this copy; that is harmless, the copy
  // still holds every row of the old version.
  if (cols.includes('due_time') && version < SCHEMA_VERSION && dbPath !== ':memory:' && db.prepare('SELECT COUNT(*) AS n FROM users').get().n > 0) {
    const backup = `${dbPath}.before-v${SCHEMA_VERSION}-${Date.now()}.bak`;
    db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
    console.log(`Database upgraded; a backup of the old version was saved to ${backup}`);
  }
  if (!cols.includes('due_time')) {
    const count = db.prepare('SELECT COUNT(*) AS n FROM tasks').get().n;
    if (count > 0 && dbPath !== ':memory:') {
      const backup = `${dbPath}.before-v2-${Date.now()}.bak`;
      db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
      console.log(`Database upgraded; a backup of the old version was saved to ${backup}`);
    }
    const old = ['id', 'title', 'description', 'status', 'priority', 'category', 'due_date', 'assignee_id', 'created_by',
      'labels', 'checklist', 'recurrence', 'spawned_next_id', 'version', 'created_at', 'updated_at', 'completed_at', 'deleted_at', 'deleted_by'];
    tx(db, () => {
      db.exec(`CREATE TABLE tasks_v2 (${TASK_COLUMNS})`);
      db.exec(`INSERT INTO tasks_v2 (${old.join(',')}) SELECT ${old.join(',')} FROM tasks`);
      db.exec('DROP TABLE tasks');
      db.exec('ALTER TABLE tasks_v2 RENAME TO tasks');
      db.exec(TASK_INDEXES);
    });
  }
  // Version 3: two-step sign-in on users, time limits on tasks. Adding columns is safe in place.
  addColumns(db, 'users', {
    totp_secret: 'TEXT',
    totp_enabled: 'INTEGER NOT NULL DEFAULT 0',
    totp_last_step: 'INTEGER NOT NULL DEFAULT 0',
    backup_codes: "TEXT NOT NULL DEFAULT '[]'",
  });
  addColumns(db, 'tasks', { sla_start_minutes: 'INTEGER', sla_done_minutes: 'INTEGER', started_at: 'INTEGER' });
  // Version 5: per-person Expenses access (NULL = the role's default: admin/manager edit, member none).
  addColumns(db, 'users', { expense_access: "TEXT CHECK (expense_access IS NULL OR expense_access IN ('none','view','edit'))" });
  // Version 7: long "Keep me signed in" sessions.
  addColumns(db, 'sessions', { remember: 'INTEGER NOT NULL DEFAULT 0' });
  // Version 8: employees and assets (new tables only).
  db.exec(PEOPLE_AND_ASSETS);
  // Version 9: Super Admin (the owner account). The person who set Opsly up (the earliest active admin)
  // becomes the first one, so an existing company keeps exactly the control it had.
  addColumns(db, 'users', { super_admin: 'INTEGER NOT NULL DEFAULT 0' });
  if (!db.prepare('SELECT 1 FROM users WHERE super_admin = 1').get()) {
    db.prepare("UPDATE users SET super_admin = 1 WHERE id = (SELECT id FROM users WHERE role = 'admin' AND active = 1 ORDER BY created_at, id LIMIT 1)").run();
  }
  // Version 10: office tools (requests, supplies, bills, vendors, announcements). New tables only.
  db.exec(OFFICE);
  // Version 11: automatic reports (schedules and saved report snapshots). New tables only.
  db.exec(AUTO_REPORTS);
  // Version 12: bell alerts already sent (warranties, low stock, bills). New table only.
  db.exec(ALERT_LOG);
  // Version 13: meetings and events. New tables only.
  db.exec(MEETINGS);
  db.exec(TASK_INDEXES);
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
}

export const REQUEST_KINDS = ['maintenance', 'it', 'internet', 'utility', 'cleaning', 'furniture', 'purchase', 'other'];
export const REQUEST_STATUSES = ['open', 'in_progress', 'waiting', 'done', 'rejected'];
export const BILL_KINDS = ['electricity', 'gas', 'water', 'internet', 'phone', 'rent', 'maintenance', 'other'];

const OFFICE = `
  CREATE TABLE IF NOT EXISTS vendors (
    id            INTEGER PRIMARY KEY,
    name          TEXT NOT NULL COLLATE NOCASE,
    category      TEXT NOT NULL DEFAULT '',
    contact_name  TEXT NOT NULL DEFAULT '',
    phone         TEXT NOT NULL DEFAULT '',
    email         TEXT NOT NULL DEFAULT '',
    address       TEXT NOT NULL DEFAULT '',
    notes         TEXT NOT NULL DEFAULT '',
    version       INTEGER NOT NULL DEFAULT 1,
    created_by    INTEGER REFERENCES users(id),
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL,
    deleted_at    INTEGER,
    deleted_by    INTEGER
  );
  CREATE UNIQUE INDEX IF NOT EXISTS uq_vendors_name ON vendors(name) WHERE deleted_at IS NULL;

  CREATE TABLE IF NOT EXISTS office_requests (
    id            INTEGER PRIMARY KEY,
    kind          TEXT NOT NULL CHECK (kind IN ('maintenance','it','internet','utility','cleaning','furniture','purchase','other')),
    title         TEXT NOT NULL,
    description   TEXT NOT NULL DEFAULT '',
    location      TEXT NOT NULL DEFAULT '',
    priority      TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high','urgent')),
    status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','waiting','done','rejected')),
    requested_by  INTEGER NOT NULL REFERENCES users(id),
    assignee_id   INTEGER REFERENCES users(id),
    vendor_id     INTEGER REFERENCES vendors(id),
    est_cost      INTEGER CHECK (est_cost IS NULL OR est_cost >= 0),
    actual_cost   INTEGER CHECK (actual_cost IS NULL OR actual_cost >= 0),
    due_date      TEXT,
    resolution    TEXT NOT NULL DEFAULT '',
    resolved_at   INTEGER,
    version       INTEGER NOT NULL DEFAULT 1,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL,
    deleted_at    INTEGER,
    deleted_by    INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_office_requests_status ON office_requests(status, deleted_at);
  CREATE TABLE IF NOT EXISTS office_request_history (
    id          INTEGER PRIMARY KEY,
    request_id  INTEGER NOT NULL REFERENCES office_requests(id),
    user_id     INTEGER,
    action      TEXT NOT NULL,
    changes     TEXT NOT NULL DEFAULT '{}',
    created_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_office_request_history ON office_request_history(request_id);
  CREATE TRIGGER IF NOT EXISTS office_request_history_no_update BEFORE UPDATE ON office_request_history
    BEGIN SELECT RAISE(ABORT, 'request history is append-only'); END;
  CREATE TRIGGER IF NOT EXISTS office_request_history_no_delete BEFORE DELETE ON office_request_history
    BEGIN SELECT RAISE(ABORT, 'request history is append-only'); END;

  CREATE TABLE IF NOT EXISTS supplies (
    id            INTEGER PRIMARY KEY,
    name          TEXT NOT NULL COLLATE NOCASE,
    category      TEXT NOT NULL DEFAULT '',
    unit          TEXT NOT NULL DEFAULT 'pcs',
    quantity      INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
    reorder_level INTEGER NOT NULL DEFAULT 0 CHECK (reorder_level >= 0),
    location      TEXT NOT NULL DEFAULT '',
    vendor_id     INTEGER REFERENCES vendors(id),
    notes         TEXT NOT NULL DEFAULT '',
    version       INTEGER NOT NULL DEFAULT 1,
    created_by    INTEGER REFERENCES users(id),
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL,
    deleted_at    INTEGER,
    deleted_by    INTEGER
  );
  CREATE UNIQUE INDEX IF NOT EXISTS uq_supplies_name ON supplies(name) WHERE deleted_at IS NULL;
  -- Every change of stock is a movement; the quantity on the item always equals the last quantity_after.
  CREATE TABLE IF NOT EXISTS supply_movements (
    id              INTEGER PRIMARY KEY,
    supply_id       INTEGER NOT NULL REFERENCES supplies(id),
    kind            TEXT NOT NULL CHECK (kind IN ('in','out','adjust')),
    qty             INTEGER NOT NULL,
    quantity_after  INTEGER NOT NULL CHECK (quantity_after >= 0),
    date            TEXT NOT NULL,
    unit_cost       INTEGER CHECK (unit_cost IS NULL OR unit_cost >= 0),
    vendor_id       INTEGER REFERENCES vendors(id),
    issued_to       TEXT NOT NULL DEFAULT '',
    note            TEXT NOT NULL DEFAULT '',
    user_id         INTEGER,
    created_at      INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_supply_movements ON supply_movements(supply_id, id);
  CREATE TRIGGER IF NOT EXISTS supply_movements_no_update BEFORE UPDATE ON supply_movements
    BEGIN SELECT RAISE(ABORT, 'stock movements are append-only'); END;
  CREATE TRIGGER IF NOT EXISTS supply_movements_no_delete BEFORE DELETE ON supply_movements
    BEGIN SELECT RAISE(ABORT, 'stock movements are append-only'); END;

  CREATE TABLE IF NOT EXISTS bills (
    id            INTEGER PRIMARY KEY,
    kind          TEXT NOT NULL CHECK (kind IN ('electricity','gas','water','internet','phone','rent','maintenance','other')),
    vendor_id     INTEGER REFERENCES vendors(id),
    account_no    TEXT NOT NULL DEFAULT '',
    period        TEXT NOT NULL DEFAULT '',
    amount        INTEGER NOT NULL CHECK (amount > 0),
    due_date      TEXT NOT NULL,
    status        TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid','paid')),
    paid_on       TEXT,
    method        TEXT NOT NULL DEFAULT '',
    reference     TEXT NOT NULL DEFAULT '',
    notes         TEXT NOT NULL DEFAULT '',
    version       INTEGER NOT NULL DEFAULT 1,
    created_by    INTEGER REFERENCES users(id),
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL,
    deleted_at    INTEGER,
    deleted_by    INTEGER,
    CHECK ((status = 'paid') = (paid_on IS NOT NULL))
  );
  CREATE INDEX IF NOT EXISTS idx_bills_due ON bills(status, due_date);

  CREATE TABLE IF NOT EXISTS announcements (
    id          INTEGER PRIMARY KEY,
    title       TEXT NOT NULL,
    body        TEXT NOT NULL DEFAULT '',
    pinned      INTEGER NOT NULL DEFAULT 0,
    expires_on  TEXT,
    version     INTEGER NOT NULL DEFAULT 1,
    created_by  INTEGER REFERENCES users(id),
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL,
    deleted_at  INTEGER,
    deleted_by  INTEGER
  );
  CREATE TABLE IF NOT EXISTS announcement_reads (
    announcement_id INTEGER NOT NULL REFERENCES announcements(id),
    user_id         INTEGER NOT NULL REFERENCES users(id),
    read_at         INTEGER NOT NULL,
    PRIMARY KEY (announcement_id, user_id)
  );
`;

const AUTO_REPORTS = `
  CREATE TABLE IF NOT EXISTS report_schedules (
    kind        TEXT PRIMARY KEY CHECK (kind IN ('daily','weekly','monthly')),
    enabled     INTEGER NOT NULL DEFAULT 0,
    hour        INTEGER NOT NULL DEFAULT 8 CHECK (hour BETWEEN 0 AND 23),
    weekday     INTEGER NOT NULL DEFAULT 1 CHECK (weekday BETWEEN 1 AND 7),
    monthday    INTEGER NOT NULL DEFAULT 1 CHECK (monthday BETWEEN 1 AND 28),
    timezone    TEXT NOT NULL DEFAULT 'UTC',
    recipients  TEXT NOT NULL DEFAULT 'admins' CHECK (recipients IN ('admins','admins_managers')),
    email       INTEGER NOT NULL DEFAULT 0,
    version     INTEGER NOT NULL DEFAULT 1,
    updated_by  INTEGER REFERENCES users(id),
    updated_at  INTEGER
  );
  -- A report is a snapshot of the numbers when it was made; PDF and Excel are drawn from it.
  CREATE TABLE IF NOT EXISTS report_runs (
    id           INTEGER PRIMARY KEY,
    kind         TEXT NOT NULL CHECK (kind IN ('daily','weekly','monthly','custom')),
    trigger      TEXT NOT NULL CHECK (trigger IN ('schedule','manual')),
    period_from  TEXT NOT NULL,
    period_to    TEXT NOT NULL,
    timezone     TEXT NOT NULL,
    snapshot     TEXT NOT NULL,
    created_by   INTEGER REFERENCES users(id),
    created_at   INTEGER NOT NULL,
    deleted_at   INTEGER,
    deleted_by   INTEGER
  );
  -- A scheduled period is made once, even after restarts or with two servers running.
  CREATE UNIQUE INDEX IF NOT EXISTS uq_report_runs_scheduled ON report_runs(kind, period_from) WHERE trigger = 'schedule';
  CREATE INDEX IF NOT EXISTS idx_report_runs_created ON report_runs(created_at);
  CREATE TRIGGER IF NOT EXISTS report_runs_fixed BEFORE UPDATE OF kind, trigger, period_from, period_to, timezone, snapshot, created_at ON report_runs
    BEGIN SELECT RAISE(ABORT, 'a saved report cannot be changed'); END;
  CREATE TRIGGER IF NOT EXISTS report_runs_no_delete BEFORE DELETE ON report_runs
    BEGIN SELECT RAISE(ABORT, 'saved reports are only hidden, never deleted'); END;
`;

const ALERT_LOG = `
  -- One row per alert sent, so each warranty stage, low-stock spell and bill stage is announced once.
  CREATE TABLE IF NOT EXISTS alert_log (
    key         TEXT PRIMARY KEY,
    kind        TEXT NOT NULL CHECK (kind IN ('warranty','stock','bill')),
    created_at  INTEGER NOT NULL
  );
  CREATE TRIGGER IF NOT EXISTS alert_log_no_update BEFORE UPDATE ON alert_log
    BEGIN SELECT RAISE(ABORT, 'alert log is append-only'); END;
  CREATE TRIGGER IF NOT EXISTS alert_log_no_delete BEFORE DELETE ON alert_log
    BEGIN SELECT RAISE(ABORT, 'alert log is append-only'); END;
`;

const MEETINGS = `
  -- A meeting (invited people) or an office event (everyone). Times are the office's wall clock in
  -- 'timezone'. Cancelling keeps the row; a repeat makes separate rows sharing series_id.
  CREATE TABLE IF NOT EXISTS meetings (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    title         TEXT NOT NULL,
    kind          TEXT NOT NULL DEFAULT 'meeting' CHECK (kind IN ('meeting','event')),
    audience      TEXT NOT NULL DEFAULT 'invited' CHECK (audience IN ('invited','everyone')),
    date          TEXT NOT NULL,
    all_day       INTEGER NOT NULL DEFAULT 0,
    start_time    TEXT,
    end_time      TEXT,
    timezone      TEXT NOT NULL DEFAULT 'UTC',
    location      TEXT NOT NULL DEFAULT '',
    link          TEXT NOT NULL DEFAULT '',
    agenda        TEXT NOT NULL DEFAULT '',
    guests        TEXT NOT NULL DEFAULT '',
    minutes       TEXT NOT NULL DEFAULT '',
    organizer_id  INTEGER NOT NULL REFERENCES users(id),
    status        TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','cancelled')),
    cancel_reason TEXT NOT NULL DEFAULT '',
    series_id     TEXT,
    reminded_key  TEXT,
    version       INTEGER NOT NULL DEFAULT 1,
    created_by    INTEGER REFERENCES users(id),
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL,
    cancelled_at  INTEGER,
    cancelled_by  INTEGER REFERENCES users(id)
  );
  CREATE INDEX IF NOT EXISTS idx_meetings_date ON meetings(date, start_time);
  CREATE INDEX IF NOT EXISTS idx_meetings_series ON meetings(series_id);
  CREATE TABLE IF NOT EXISTS meeting_attendees (
    meeting_id    INTEGER NOT NULL REFERENCES meetings(id),
    user_id       INTEGER NOT NULL REFERENCES users(id),
    response      TEXT NOT NULL DEFAULT 'pending' CHECK (response IN ('pending','yes','maybe','no')),
    responded_at  INTEGER,
    PRIMARY KEY (meeting_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_meeting_attendees_user ON meeting_attendees(user_id);
  CREATE TRIGGER IF NOT EXISTS meetings_no_delete BEFORE DELETE ON meetings
    BEGIN SELECT RAISE(ABORT, 'meetings are cancelled, never deleted'); END;
`;

export const EMPLOYEE_STATUSES = ['active', 'probation', 'on_leave', 'resigned', 'terminated'];
export const ASSET_STATUSES = ['available', 'assigned', 'repair', 'damaged', 'retired'];
export const ASSET_CONDITIONS = ['new', 'good', 'fair', 'poor', 'damaged'];
const PEOPLE_AND_ASSETS = `
  CREATE TABLE IF NOT EXISTS employees (
    id              INTEGER PRIMARY KEY,
    emp_code        TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name            TEXT NOT NULL,
    email           TEXT NOT NULL DEFAULT '',
    phone           TEXT NOT NULL DEFAULT '',
    department      TEXT NOT NULL DEFAULT '',
    designation     TEXT NOT NULL DEFAULT '',
    joining_date    TEXT,
    leaving_date    TEXT,
    status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN (${list(EMPLOYEE_STATUSES)})),
    user_id         INTEGER UNIQUE REFERENCES users(id),
    emergency_contact TEXT NOT NULL DEFAULT '',
    address         TEXT NOT NULL DEFAULT '',
    notes           TEXT NOT NULL DEFAULT '',
    version         INTEGER NOT NULL DEFAULT 1,
    created_by      INTEGER REFERENCES users(id),
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL,
    deleted_at      INTEGER,
    deleted_by      INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_employees_status ON employees(status);
  CREATE TABLE IF NOT EXISTS employee_checklist (
    id          INTEGER PRIMARY KEY,
    employee_id INTEGER NOT NULL REFERENCES employees(id),
    kind        TEXT NOT NULL CHECK (kind IN ('onboarding','offboarding')),
    label       TEXT NOT NULL,
    position    INTEGER NOT NULL DEFAULT 0,
    done_at     INTEGER,
    done_by     INTEGER REFERENCES users(id),
    created_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_emp_checklist ON employee_checklist(employee_id);
  CREATE TABLE IF NOT EXISTS employee_files (
    id          INTEGER PRIMARY KEY,
    employee_id INTEGER NOT NULL REFERENCES employees(id),
    user_id     INTEGER REFERENCES users(id),
    label       TEXT NOT NULL DEFAULT '',
    filename    TEXT NOT NULL,
    mime        TEXT NOT NULL,
    size        INTEGER NOT NULL,
    storage_key TEXT NOT NULL UNIQUE,
    sha256      TEXT NOT NULL,
    created_at  INTEGER NOT NULL,
    deleted_at  INTEGER,
    deleted_by  INTEGER
  );
  CREATE TABLE IF NOT EXISTS employee_history (
    id          INTEGER PRIMARY KEY,
    employee_id INTEGER NOT NULL,
    user_id     INTEGER,
    action      TEXT NOT NULL,
    changes     TEXT NOT NULL DEFAULT '{}',
    created_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_emp_history ON employee_history(employee_id);
  CREATE TRIGGER IF NOT EXISTS employee_history_no_update BEFORE UPDATE ON employee_history
    BEGIN SELECT RAISE(ABORT, 'employee history is append-only'); END;
  CREATE TRIGGER IF NOT EXISTS employee_history_no_delete BEFORE DELETE ON employee_history
    BEGIN SELECT RAISE(ABORT, 'employee history is append-only'); END;

  CREATE TABLE IF NOT EXISTS assets (
    id               INTEGER PRIMARY KEY,
    asset_tag        TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name             TEXT NOT NULL,
    category         TEXT NOT NULL,
    brand            TEXT NOT NULL DEFAULT '',
    model            TEXT NOT NULL DEFAULT '',
    serial_number    TEXT NOT NULL DEFAULT '',
    purchase_date    TEXT,
    purchase_price   INTEGER,
    vendor           TEXT NOT NULL DEFAULT '',
    invoice_no       TEXT NOT NULL DEFAULT '',
    warranty_until   TEXT,
    condition        TEXT NOT NULL DEFAULT 'good' CHECK (condition IN (${list(ASSET_CONDITIONS)})),
    status           TEXT NOT NULL DEFAULT 'available' CHECK (status IN (${list(ASSET_STATUSES)})),
    employee_id      INTEGER REFERENCES employees(id),
    location         TEXT NOT NULL DEFAULT '',
    notes            TEXT NOT NULL DEFAULT '',
    version          INTEGER NOT NULL DEFAULT 1,
    created_by       INTEGER REFERENCES users(id),
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL,
    deleted_at       INTEGER,
    deleted_by       INTEGER,
    CHECK ((status = 'assigned') = (employee_id IS NOT NULL))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS uq_assets_serial ON assets(serial_number COLLATE NOCASE) WHERE serial_number <> '' AND deleted_at IS NULL;
  CREATE INDEX IF NOT EXISTS idx_assets_employee ON assets(employee_id);
  CREATE INDEX IF NOT EXISTS idx_assets_status ON assets(status);
  CREATE TABLE IF NOT EXISTS asset_assignments (
    id             INTEGER PRIMARY KEY,
    asset_id       INTEGER NOT NULL REFERENCES assets(id),
    employee_id    INTEGER NOT NULL REFERENCES employees(id),
    assigned_on    TEXT NOT NULL,
    returned_on    TEXT,
    condition_out  TEXT,
    condition_in   TEXT,
    note_out       TEXT NOT NULL DEFAULT '',
    note_in        TEXT NOT NULL DEFAULT '',
    assigned_by    INTEGER REFERENCES users(id),
    returned_by    INTEGER REFERENCES users(id),
    created_at     INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_asg_asset ON asset_assignments(asset_id);
  CREATE INDEX IF NOT EXISTS idx_asg_employee ON asset_assignments(employee_id);
  CREATE UNIQUE INDEX IF NOT EXISTS uq_asg_open ON asset_assignments(asset_id) WHERE returned_on IS NULL;
  CREATE TRIGGER IF NOT EXISTS asset_assignments_no_delete BEFORE DELETE ON asset_assignments
    BEGIN SELECT RAISE(ABORT, 'asset assignment history is kept'); END;
  CREATE TABLE IF NOT EXISTS asset_maintenance (
    id           INTEGER PRIMARY KEY,
    asset_id     INTEGER NOT NULL REFERENCES assets(id),
    kind         TEXT NOT NULL CHECK (kind IN ('repair','service','upgrade','inspection')),
    description  TEXT NOT NULL,
    vendor       TEXT NOT NULL DEFAULT '',
    cost         INTEGER,
    opened_on    TEXT NOT NULL,
    closed_on    TEXT,
    result       TEXT NOT NULL DEFAULT '',
    status_before TEXT,
    created_by   INTEGER REFERENCES users(id),
    closed_by    INTEGER REFERENCES users(id),
    created_at   INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_maint_asset ON asset_maintenance(asset_id);
  CREATE TRIGGER IF NOT EXISTS asset_maintenance_no_delete BEFORE DELETE ON asset_maintenance
    BEGIN SELECT RAISE(ABORT, 'maintenance records are kept'); END;
  CREATE TABLE IF NOT EXISTS asset_history (
    id         INTEGER PRIMARY KEY,
    asset_id   INTEGER NOT NULL,
    user_id    INTEGER,
    action     TEXT NOT NULL,
    changes    TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_asset_history ON asset_history(asset_id);
  CREATE TRIGGER IF NOT EXISTS asset_history_no_update BEFORE UPDATE ON asset_history
    BEGIN SELECT RAISE(ABORT, 'asset history is append-only'); END;
  CREATE TRIGGER IF NOT EXISTS asset_history_no_delete BEFORE DELETE ON asset_history
    BEGIN SELECT RAISE(ABORT, 'asset history is append-only'); END;
`;

function addColumns(db, table, columns) {
  const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
  for (const [name, type] of Object.entries(columns)) {
    if (!have.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  }
}

const TASK_INDEXES = `
  CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON tasks(assignee_id);
  CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks(due_date);
  CREATE INDEX IF NOT EXISTS idx_tasks_deleted ON tasks(deleted_at);`;

/** Run fn inside a transaction; roll back on any error. */
export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
