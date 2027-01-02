// Task domain logic: validation, permissions, history, recurrence.
import crypto from 'node:crypto';
import { RECURRENCES, REMINDERS } from './db.js';

export { RECURRENCES, REMINDERS };
export const STATUSES = ['todo', 'in_progress', 'review', 'done'];
export const PRIORITIES = ['low', 'medium', 'high', 'urgent'];
export const CATEGORIES = ['general', 'it', 'hr', 'finance', 'office', 'security'];
export const EDITABLE = ['title', 'description', 'status', 'priority', 'category', 'start_date', 'due_date', 'due_time',
  'assignee_id', 'labels', 'checklist', 'recurrence', 'reminder', 'estimate_minutes', 'spent_minutes',
  'department', 'location', 'blocked_by', 'sla_start_minutes', 'sla_done_minutes'];
export const TASK_DEFAULTS = {
  description: '', status: 'todo', priority: 'medium', category: 'general', start_date: null, due_date: null, due_time: null,
  assignee_id: null, labels: [], checklist: [], recurrence: 'none', reminder: 'none', estimate_minutes: null, spent_minutes: 0,
  department: '', location: '', blocked_by: null, sla_start_minutes: null, sla_done_minutes: null,
};

// Time limits ("start within" / "finish within"), counted from when the task was created.
export const SLA_MAX_MINUTES = 60 * 24 * 365;
const MIN_MS = 60 * 1000;
/**
 * Where a task stands against its time limits. Each entry:
 * { kind: 'start'|'done', by (ms), state: 'ok'|'warn'|'late'|'met'|'missed' }.
 * "warn" is the last quarter of the allowed time.
 */
export function slaInfo(t, now = Date.now()) {
  if (!t || t.deleted_at) return null;
  const out = [];
  const check = (kind, minutes, finishedAt) => {
    if (!minutes) return;
    const by = t.created_at + minutes * MIN_MS;
    let state;
    if (finishedAt) state = finishedAt <= by ? 'met' : 'missed';
    else if (now > by) state = 'late';
    else state = by - now <= minutes * MIN_MS * 0.25 ? 'warn' : 'ok';
    out.push({ kind, by, state });
  };
  check('start', t.sla_start_minutes, t.started_at ?? (t.status !== 'todo' ? (t.completed_at ?? t.updated_at) : null));
  check('done', t.sla_done_minutes, t.status === 'done' ? t.completed_at ?? t.updated_at : null);
  return out.length ? out : null;
}

export const isValidTime = (s) => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);

/** Is `value` a known category (built-in, or a custom one that is not archived)? */
export function categoryExists(db, value) {
  if (CATEGORIES.includes(value)) return true;
  return !!(db && db.prepare("SELECT id FROM options WHERE kind = 'category' AND value = ? AND archived = 0").get(value));
}

export class HttpError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; this.extra = extra; }
}

export function isValidDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/**
 * Validate and normalise task input. `partial` = only validate fields present.
 * Returns a clean object containing only editable fields.
 */
export function validateTask(input, { partial = false, db } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, 'Invalid request body.');
  const out = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(input, k);
  const fail = (field, msg) => { throw new HttpError(400, msg, { field }); };

  if (!partial || has('title')) {
    const t = typeof input.title === 'string' ? input.title.replace(/\s+/g, ' ').trim() : '';
    if (!t) fail('title', 'Title is required.');
    if (t.length > 200) fail('title', 'Title must be 200 characters or fewer.');
    out.title = t;
  }
  if (has('description')) {
    if (typeof input.description !== 'string') fail('description', 'Description must be text.');
    if (input.description.length > 5000) fail('description', 'Description must be 5000 characters or fewer.');
    out.description = input.description;
  }
  for (const [key, list] of [['status', STATUSES], ['priority', PRIORITIES], ['recurrence', RECURRENCES], ['reminder', REMINDERS]]) {
    if (has(key)) {
      if (!list.includes(input[key])) fail(key, `Invalid ${key}.`);
      out[key] = input[key];
    }
  }
  if (has('category')) {
    const c = typeof input.category === 'string' ? input.category.trim() : '';
    if (!c || !categoryExists(db, c)) fail('category', 'Choose a category from the list, or add it as a custom category first.');
    out.category = c;
  }
  for (const [key, label] of [['start_date', 'Start date'], ['due_date', 'Due date']]) {
    if (!has(key)) continue;
    if (input[key] === null || input[key] === '') out[key] = null;
    else if (!isValidDate(input[key])) fail(key, `${label} must be a valid date (YYYY-MM-DD).`);
    else out[key] = input[key];
  }
  if (has('due_time')) {
    if (input.due_time === null || input.due_time === '') out.due_time = null;
    else if (!isValidTime(input.due_time)) fail('due_time', 'Time must be HH:MM (24-hour), e.g. 14:30.');
    else out.due_time = input.due_time;
  }
  for (const [key, label, max] of [['estimate_minutes', 'Estimate', 100000], ['spent_minutes', 'Time spent', 1000000]]) {
    if (!has(key)) continue;
    if (input[key] === null || input[key] === '') { out[key] = key === 'spent_minutes' ? 0 : null; continue; }
    const n = Number(input[key]);
    if (!Number.isInteger(n) || n < 0 || n > max) fail(key, `${label} must be a whole number of minutes between 0 and ${max}.`);
    out[key] = key === 'estimate_minutes' && n === 0 ? null : n;
  }
  for (const [key, label] of [['sla_start_minutes', 'Start within'], ['sla_done_minutes', 'Finish within']]) {
    if (!has(key)) continue;
    if (input[key] === null || input[key] === '' || input[key] === 0) { out[key] = null; continue; }
    const n = Number(input[key]);
    if (!Number.isInteger(n) || n < 5 || n > SLA_MAX_MINUTES) fail(key, `${label} must be between 5 minutes and 1 year.`);
    out[key] = n;
  }
  for (const [key, label] of [['department', 'Department'], ['location', 'Location']]) {
    if (!has(key)) continue;
    if (input[key] === null) { out[key] = ''; continue; }
    if (typeof input[key] !== 'string') fail(key, `${label} must be text.`);
    const v = input[key].replace(/\s+/g, ' ').trim();
    if (v.length > 60) fail(key, `${label} must be 60 characters or fewer.`);
    out[key] = v;
  }
  if (has('blocked_by')) {
    if (input.blocked_by === null || input.blocked_by === '') out.blocked_by = null;
    else {
      const id = Number(input.blocked_by);
      const t = Number.isInteger(id) && db?.prepare('SELECT id FROM tasks WHERE id = ? AND deleted_at IS NULL').get(id);
      if (!t) fail('blocked_by', 'The task this depends on was not found (it may be in the trash).');
      out.blocked_by = id;
    }
  }
  if (has('assignee_id')) {
    if (input.assignee_id === null || input.assignee_id === '') out.assignee_id = null;
    else {
      const id = Number(input.assignee_id);
      const u = Number.isInteger(id) && db.prepare('SELECT id FROM users WHERE id = ? AND active = 1').get(id);
      if (!u) fail('assignee_id', 'Assignee must be an active user.');
      out.assignee_id = id;
    }
  }
  if (has('labels')) {
    if (!Array.isArray(input.labels)) fail('labels', 'Labels must be a list.');
    const labels = [...new Set(input.labels.map((l) => String(l).trim().toLowerCase().replace(/^#/, '')).filter(Boolean))];
    if (labels.length > 10) fail('labels', 'At most 10 labels.');
    if (labels.some((l) => l.length > 30)) fail('labels', 'Each label must be 30 characters or fewer.');
    out.labels = labels;
  }
  if (has('checklist')) {
    if (!Array.isArray(input.checklist)) fail('checklist', 'Checklist must be a list.');
    if (input.checklist.length > 50) fail('checklist', 'At most 50 checklist items.');
    out.checklist = input.checklist.map((item) => {
      const text = String(item?.text ?? '').trim();
      if (!text) fail('checklist', 'Checklist items cannot be empty.');
      if (text.length > 200) fail('checklist', 'Checklist items must be 200 characters or fewer.');
      const id = typeof item.id === 'string' && /^[\w-]{1,40}$/.test(item.id) ? item.id : crypto.randomUUID();
      return { id, text, done: Boolean(item.done) };
    });
  }
  return out;
}

/**
 * Checks that need the whole task after a change: date order, dependency cycles,
 * and "cannot finish before the task it depends on".
 */
export function checkTaskRules(db, merged, id = null) {
  const fail = (field, msg) => { throw new HttpError(400, msg, { field }); };
  if (merged.start_date && merged.due_date && merged.start_date > merged.due_date) {
    fail('start_date', 'Start date must be on or before the due date.');
  }
  if (merged.due_time && !merged.due_date) fail('due_time', 'Set a due date before setting a time.');
  if (merged.sla_start_minutes && merged.sla_done_minutes && merged.sla_start_minutes > merged.sla_done_minutes) {
    fail('sla_start_minutes', '"Start within" must not be longer than "Finish within".');
  }
  if (id && merged.status === 'done') {
    const pending = db.prepare(`SELECT u.name FROM approvals a JOIN users u ON u.id = a.approver_id
      WHERE a.task_id = ? AND a.status = 'pending'`).get(id);
    if (pending) fail('status', `Waiting for approval from ${pending.name}. It can be marked done once it is approved.`);
  }
  if (merged.blocked_by) {
    if (id && merged.blocked_by === id) fail('blocked_by', 'A task cannot depend on itself.');
    // Walk the chain: A depends on B depends on ... must never come back to this task.
    let cur = merged.blocked_by;
    for (let i = 0; i < 100 && cur; i += 1) {
      const row = db.prepare('SELECT id, blocked_by FROM tasks WHERE id = ?').get(cur);
      if (!row) break;
      if (id && row.blocked_by === id) fail('blocked_by', 'That would create a loop: the other task already depends on this one.');
      cur = row.blocked_by;
    }
    if (merged.status === 'done') {
      const b = db.prepare('SELECT id, title, status, deleted_at FROM tasks WHERE id = ?').get(merged.blocked_by);
      if (b && b.status !== 'done' && !b.deleted_at) fail('status', `Finish "${b.title}" first: this task depends on it.`);
    }
  }
}

export function rowToTask(row) {
  if (!row) return null;
  return {
    ...row,
    labels: JSON.parse(row.labels),
    checklist: JSON.parse(row.checklist),
  };
}

export function canEdit(user, task) {
  return user.role === 'admin' || user.role === 'manager'
    || task.created_by === user.id || task.assignee_id === user.id;
}
export function canDelete(user, task) {
  return user.role === 'admin' || user.role === 'manager' || task.created_by === user.id;
}

export function addHistory(db, taskId, userId, action, changes = {}) {
  db.prepare('INSERT INTO task_history (task_id, user_id, action, changes, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(taskId, userId, action, JSON.stringify(changes), Date.now());
}

const toDb = (k, v) => (k === 'labels' || k === 'checklist' ? JSON.stringify(v) : v);
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function insertTask(db, data, userId, historyExtra = {}) {
  const now = Date.now();
  const t = { ...TASK_DEFAULTS, ...data };
  const cols = ['title', ...EDITABLE.filter((k) => k !== 'title')];
  const r = db.prepare(`INSERT INTO tasks (${cols.join(', ')}, created_by, created_at, updated_at, completed_at, started_at)
      VALUES (${cols.map(() => '?').join(',')},?,?,?,?,?)`).run(
    ...cols.map((k) => toDb(k, t[k])), userId, now, now, t.status === 'done' ? now : null, t.status === 'todo' ? null : now,
  );
  const id = Number(r.lastInsertRowid);
  addHistory(db, id, userId, 'created', { ...t, ...historyExtra });
  return id;
}

/** Apply a validated patch. Returns { task, changes, spawnedId }. Caller handles tx. */
export function applyUpdate(db, current, patch, userId, action = 'updated') {
  const changes = {};
  for (const k of EDITABLE) {
    if (k in patch && !same(current[k], patch[k])) changes[k] = [current[k], patch[k]];
  }
  if (!Object.keys(changes).length) return { task: current, changes, spawnedId: null };

  const now = Date.now();
  const sets = Object.keys(changes).map((k) => `${k} = ?`);
  const vals = Object.keys(changes).map((k) => toDb(k, changes[k][1]));
  if (changes.status) {
    sets.push('completed_at = ?');
    vals.push(changes.status[1] === 'done' ? now : null);
    // Work started: remembered once, for "start within" time limits and reports.
    if (changes.status[1] !== 'todo' && !current.started_at) { sets.push('started_at = ?'); vals.push(now); }
  }
  sets.push('version = version + 1', 'updated_at = ?');
  vals.push(now, current.id);
  db.prepare(`UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  addHistory(db, current.id, userId, action, changes);

  let spawnedId = null;
  const updated = rowToTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(current.id));
  // Recurring task: completing it creates the next one, exactly once.
  if (changes.status && updated.status === 'done' && updated.recurrence !== 'none' && !updated.spawned_next_id) {
    const nextDueDate = nextDue(updated.due_date, updated.recurrence);
    let nextStart = null;
    if (updated.start_date && isValidDate(updated.due_date)) {
      const span = (Date.parse(`${updated.due_date}T00:00:00Z`) - Date.parse(`${updated.start_date}T00:00:00Z`)) / 86400000;
      nextStart = new Date(Date.parse(`${nextDueDate}T00:00:00Z`) - span * 86400000).toISOString().slice(0, 10);
    }
    const copy = Object.fromEntries(EDITABLE.map((k) => [k, updated[k]]));
    spawnedId = insertTask(db, {
      ...copy, status: 'todo', spent_minutes: 0, blocked_by: null,
      checklist: updated.checklist.map((c) => ({ ...c, done: false })),
      due_date: nextDueDate, start_date: nextStart,
    }, userId);
    addHistory(db, spawnedId, userId, 'recurred', { from_task: updated.id });
    db.prepare('UPDATE tasks SET spawned_next_id = ? WHERE id = ?').run(spawnedId, updated.id);
    updated.spawned_next_id = spawnedId;
  }
  return { task: updated, changes, spawnedId };
}

/** Next due date for a recurrence; clamps month-end (Jan 31 -> Feb 28/29). */
export function nextDue(due, recurrence, todayStr = new Date().toISOString().slice(0, 10)) {
  const base = isValidDate(due) ? due : todayStr;
  const [y, m, d] = base.split('-').map(Number);
  const addMonths = (n) => {
    const lastDay = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
    return new Date(Date.UTC(y, m - 1 + n, Math.min(d, lastDay)));
  };
  let next;
  if (recurrence === 'daily') next = new Date(Date.UTC(y, m - 1, d + 1));
  else if (recurrence === 'weekdays') {
    next = new Date(Date.UTC(y, m - 1, d + 1));
    while ([0, 6].includes(next.getUTCDay())) next.setUTCDate(next.getUTCDate() + 1);
  } else if (recurrence === 'weekly') next = new Date(Date.UTC(y, m - 1, d + 7));
  else if (recurrence === 'biweekly') next = new Date(Date.UTC(y, m - 1, d + 14));
  else if (recurrence === 'quarterly') next = addMonths(3);
  else if (recurrence === 'yearly') next = addMonths(12);
  else next = addMonths(1);
  return next.toISOString().slice(0, 10);
}

/** CSV cell: quote, and neutralise spreadsheet formula injection. */
export function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}
