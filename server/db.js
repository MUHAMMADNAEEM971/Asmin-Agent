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

    CREATE TABLE IF NOT EXISTS tasks (
      id              INTEGER PRIMARY KEY,
      title           TEXT NOT NULL,
      description     TEXT NOT NULL DEFAULT '',
      status          TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','review','done')),
      priority        TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high','urgent')),
      category        TEXT NOT NULL DEFAULT 'general',
      due_date        TEXT,
      assignee_id     INTEGER REFERENCES users(id),
      created_by      INTEGER NOT NULL REFERENCES users(id),
      labels          TEXT NOT NULL DEFAULT '[]',
      checklist       TEXT NOT NULL DEFAULT '[]',
      recurrence      TEXT NOT NULL DEFAULT 'none' CHECK (recurrence IN ('none','daily','weekly','monthly')),
      spawned_next_id INTEGER,
      version         INTEGER NOT NULL DEFAULT 1,
      created_at      INTEGER NOT NULL,
      updated_at      INTEGER NOT NULL,
      completed_at    INTEGER,
      deleted_at      INTEGER,
      deleted_by      INTEGER
    );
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

    CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_log
      BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_log
      BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS history_no_update BEFORE UPDATE ON task_history
      BEGIN SELECT RAISE(ABORT, 'task history is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS history_no_delete BEFORE DELETE ON task_history
      BEGIN SELECT RAISE(ABORT, 'task history is append-only'); END;
  `);
  return db;
}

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
