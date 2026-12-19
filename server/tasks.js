// Task domain logic: validation, permissions, history, recurrence.
import crypto from 'node:crypto';

export const STATUSES = ['todo', 'in_progress', 'review', 'done'];
export const PRIORITIES = ['low', 'medium', 'high', 'urgent'];
export const CATEGORIES = ['general', 'it', 'hr', 'finance', 'office', 'security'];
export const RECURRENCES = ['none', 'daily', 'weekly', 'monthly'];
const EDITABLE = ['title', 'description', 'status', 'priority', 'category', 'due_date',
  'assignee_id', 'labels', 'checklist', 'recurrence'];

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
  for (const [key, list] of [['status', STATUSES], ['priority', PRIORITIES], ['category', CATEGORIES], ['recurrence', RECURRENCES]]) {
    if (has(key)) {
      if (!list.includes(input[key])) fail(key, `Invalid ${key}.`);
      out[key] = input[key];
    }
  }
  if (has('due_date')) {
    if (input.due_date === null || input.due_date === '') out.due_date = null;
    else if (!isValidDate(input.due_date)) fail('due_date', 'Due date must be a valid date (YYYY-MM-DD).');
    else out.due_date = input.due_date;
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

export function insertTask(db, data, userId) {
  const now = Date.now();
  const t = {
    description: '', status: 'todo', priority: 'medium', category: 'general', due_date: null,
    assignee_id: null, labels: [], checklist: [], recurrence: 'none', ...data,
  };
  const r = db.prepare(`INSERT INTO tasks (title, description, status, priority, category, due_date,
      assignee_id, created_by, labels, checklist, recurrence, created_at, updated_at, completed_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    t.title, t.description, t.status, t.priority, t.category, t.due_date, t.assignee_id, userId,
    JSON.stringify(t.labels), JSON.stringify(t.checklist), t.recurrence, now, now, t.status === 'done' ? now : null,
  );
  const id = Number(r.lastInsertRowid);
  addHistory(db, id, userId, 'created', { ...t });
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
  }
  sets.push('version = version + 1', 'updated_at = ?');
  vals.push(now, current.id);
  db.prepare(`UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  addHistory(db, current.id, userId, action, changes);

  let spawnedId = null;
  const updated = rowToTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(current.id));
  // Recurring task: completing it creates the next one, exactly once.
  if (changes.status && updated.status === 'done' && updated.recurrence !== 'none' && !updated.spawned_next_id) {
    spawnedId = insertTask(db, {
      title: updated.title, description: updated.description, priority: updated.priority,
      category: updated.category, assignee_id: updated.assignee_id, labels: updated.labels,
      checklist: updated.checklist.map((c) => ({ ...c, done: false })), recurrence: updated.recurrence,
      due_date: nextDue(updated.due_date, updated.recurrence),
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
  let next;
  if (recurrence === 'daily') next = new Date(Date.UTC(y, m - 1, d + 1));
  else if (recurrence === 'weekly') next = new Date(Date.UTC(y, m - 1, d + 7));
  else {
    const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    next = new Date(Date.UTC(y, m, Math.min(d, lastDay)));
  }
  return next.toISOString().slice(0, 10);
}

/** CSV cell: quote, and neutralise spreadsheet formula injection. */
export function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}
