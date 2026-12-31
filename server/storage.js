// Where the data lives, and how it survives deploys.
//
// The bug this fixes (live site, Hostinger): Opsly kept its database in the home folder only when
// the host passed a PORT setting. Hostinger runs Node apps behind LiteSpeed's runner, which does
// not have to set PORT, so the database fell back to data/ INSIDE the app folder. Hostinger
// replaces that folder on every deploy, so after some updates the app started with an empty
// database and showed "Set up Opsly" again.
//
// Now:
// 1. The database is always kept outside the app folder (~/asmin-data/asmin.db) unless DB_PATH says
//    otherwise. PORT plays no part.
// 2. rescueDatabase(): when that file has no accounts yet, the newest Opsly database left inside an
//    app folder (this one, or an older build next to it) is copied there, with its attachments. The
//    originals are never changed or deleted.
// 3. startDailyBackups(): a dated copy in <data folder>/backups every day, 14 kept.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DB_NAMES = ['asmin.db', 'opsly.db'];
const APP_NAMES = new Set(['opsly', 'asmin']);

/** Looks at a database through a private copy, so the original (maybe in use) is never touched. */
export function inspectDatabase(file) {
  if (!fs.existsSync(file)) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opsly-inspect-'));
  const copy = path.join(dir, 'copy.db');
  try {
    fs.copyFileSync(file, copy);
    for (const ext of ['-wal']) if (fs.existsSync(file + ext)) fs.copyFileSync(file + ext, copy + ext);
    const db = new DatabaseSync(copy);
    try {
      const has = (t) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t));
      const count = (t) => (has(t) ? db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n : 0);
      const mtime = Math.max(...[file, `${file}-wal`].filter((f) => fs.existsSync(f)).map((f) => fs.statSync(f).mtimeMs));
      return { file, users: count('users'), tasks: count('tasks'), expenses: count('expense_entries'), lastChange: mtime, copy, dir };
    } finally { db.close(); }
  } catch (err) {
    fs.rmSync(dir, { recursive: true, force: true });
    return { file, error: err.message, users: 0 };
  }
}

const cleanup = (info) => { if (info?.dir) fs.rmSync(info.dir, { recursive: true, force: true }); };

function isOpslyApp(dir) {
  try { return APP_NAMES.has(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).name); } catch { return false; }
}

/** Opsly databases inside app folders: this app, and Opsly builds next to it (up to 3 levels). */
export function findAppFolderDatabases(appRoot, { maxVisits = 3000 } = {}) {
  const found = new Set();
  const addApp = (dir) => { for (const n of DB_NAMES) { const f = path.join(dir, 'data', n); if (fs.existsSync(f)) found.add(path.resolve(f)); } };
  addApp(appRoot);
  let visits = 0;
  const walk = (dir, depth) => {
    if (depth < 0 || visits > maxVisits) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (!e.isDirectory() || e.name === 'node_modules' || e.name.startsWith('.')) continue;
      visits += 1;
      const sub = path.join(dir, e.name);
      if (isOpslyApp(sub)) addApp(sub);
      else walk(sub, depth - 1);
    }
  };
  // The folder that holds this build (for example hbuilds/), and the one above it.
  for (const base of [path.dirname(appRoot), path.dirname(path.dirname(appRoot))]) walk(base, 2);
  return [...found];
}

/**
 * Before the server opens `target`: if it is missing or has no accounts, copy in the newest Opsly
 * database that has accounts from an app folder. Returns what happened, for the log.
 */
export function rescueDatabase({ target, appRoot, log = console.log, now = Date.now() }) {
  if (!target || target === ':memory:') return { action: 'none' };
  const current = inspectDatabase(target);
  cleanup(current);
  if (current && current.users > 0) return { action: 'kept', users: current.users };
  const resolvedTarget = path.resolve(target);
  const candidates = findAppFolderDatabases(appRoot)
    .filter((f) => f !== resolvedTarget)
    .map(inspectDatabase)
    .filter(Boolean);
  // Real work beats a database that only holds a just-created admin (made after a reset), then newest.
  const real = (c) => (c.tasks + c.expenses > 0 || c.users > 1 ? 1 : 0);
  const usable = candidates.filter((c) => c.users > 0).sort((a, b) => real(b) - real(a) || b.lastChange - a.lastChange);
  for (const c of candidates) if (c !== usable[0]) cleanup(c);
  const best = usable[0];
  if (!best) return { action: current ? 'empty' : 'new', looked: candidates.length };
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (current) {
      // An empty database (no accounts) made by an earlier start: keep it aside, never delete.
      for (const ext of ['', '-wal', '-shm']) if (fs.existsSync(target + ext)) fs.renameSync(target + ext, `${target}.empty-${now}.bak${ext}`);
    }
    const db = new DatabaseSync(best.copy);
    try { db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`); } finally { db.close(); }
    const fromFiles = path.join(path.dirname(best.file), 'attachments');
    if (fs.existsSync(fromFiles)) fs.cpSync(fromFiles, path.join(path.dirname(target), 'attachments'), { recursive: true, force: false, errorOnExist: false });
    log(`Opsly data: recovered the database from ${best.file} (${best.users} accounts, ${best.tasks} tasks, ${best.expenses} expense entries) into ${target}. The original was left untouched.`);
    return { action: 'recovered', from: best.file, users: best.users, tasks: best.tasks };
  } finally { cleanup(best); }
}

const day = (ms) => new Date(ms).toISOString().slice(0, 10);

/** One backup a day in <data folder>/backups, keeping the newest `keep`. Returns a stop function. */
export function startDailyBackups(db, dbPath, { keep = 14, everyMs = 6 * 3600_000, now = () => Date.now(), log = console.log } = {}) {
  if (!dbPath || dbPath === ':memory:') return { stop() {}, runNow() { return null; } };
  const dir = path.join(path.dirname(path.resolve(dbPath)), 'backups');
  const runNow = () => {
    try {
      if (!db.prepare('SELECT COUNT(*) AS n FROM users').get().n) return null; // nothing worth keeping yet
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `opsly-${day(now())}.db`);
      if (fs.existsSync(file)) return file;
      db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
      const old = listBackups(dbPath).slice(keep);
      for (const b of old) fs.rmSync(b.file, { force: true });
      log(`Opsly data: daily backup saved to ${file}`);
      return file;
    } catch (err) { log(`Opsly data: daily backup failed: ${err.message}`); return null; }
  };
  runNow();
  const timer = setInterval(runNow, everyMs);
  timer.unref?.();
  return { stop: () => clearInterval(timer), runNow };
}

export function listBackups(dbPath) {
  if (!dbPath || dbPath === ':memory:') return [];
  const dir = path.join(path.dirname(path.resolve(dbPath)), 'backups');
  try {
    return fs.readdirSync(dir).filter((f) => /^opsly-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().reverse()
      .map((f) => ({ file: path.join(dir, f), name: f, sizeBytes: fs.statSync(path.join(dir, f)).size }));
  } catch { return []; }
}
