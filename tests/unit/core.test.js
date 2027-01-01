import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseQuickAdd } from '../../public/js/quickadd.js';
import { nextDue, csvCell, validateTask, isValidDate } from '../../server/tasks.js';
import { passwordProblem, hashPassword, verifyPassword } from '../../server/security.js';
import { openDb, resolveDbPath } from '../../server/db.js';
import { createApp } from '../../server/app.js';

// Fixed "today" = Wednesday 2026-12-16 for deterministic parsing.
const today = new Date(2026, 11, 16);
const users = [
  { id: 1, name: 'Ayesha Admin', email: 'ayesha@x.io', isMe: true },
  { id: 2, name: 'Sara Khan', email: 'sara.k@x.io' },
  { id: 3, name: 'Old Person', email: 'old@x.io', active: false },
];
const qa = (s) => parseQuickAdd(s, { today, users });

test('quick add: plain title is untouched', () => {
  assert.deepEqual(qa('Order printer toner'), { title: 'Order printer toner', due_date: null, due_time: null, priority: null, category: null, labels: [], assignee_id: null, recurrence: null });
});

test('quick add: relative dates', () => {
  assert.equal(qa('x today').due_date, '2026-12-16');
  assert.equal(qa('x tomorrow').due_date, '2026-12-17');
  assert.equal(qa('x friday').due_date, '2026-12-18');
  assert.equal(qa('x wed').due_date, '2026-12-16'); // same weekday = today
  assert.equal(qa('x monday').due_date, '2026-12-21');
  assert.equal(qa('x next week').due_date, '2026-12-21');
  assert.equal(qa('x in 3 days').due_date, '2026-12-19');
  assert.equal(qa('x in 2 weeks').due_date, '2026-12-30');
});

test('quick add: absolute dates, rolling into next year, invalid ignored', () => {
  assert.equal(qa('x dec 25').due_date, '2026-12-25');
  assert.equal(qa('x 3 jan').due_date, '2027-01-03');
  assert.equal(qa('x 2027-02-28').due_date, '2027-02-28');
  const bad = qa('x 2027-02-30');
  assert.equal(bad.due_date, null);
  assert.equal(bad.title, 'x 2027-02-30');
  assert.equal(qa('x feb 30').due_date, null);
});

test('quick add: priority, category, labels, assignee, repeat', () => {
  const r = qa('Pay internet bill !high #finance #bills @sara every month');
  assert.equal(r.title, 'Pay internet bill');
  assert.equal(r.priority, 'high');
  assert.equal(r.category, 'finance');
  assert.deepEqual(r.labels, ['bills']);
  assert.equal(r.assignee_id, 2);
  assert.equal(r.recurrence, 'monthly');
  assert.equal(r.due_date, '2026-12-16'); // repeat without a date starts today
  assert.equal(qa('x @me').assignee_id, 1);
  assert.equal(qa('x !1').priority, 'urgent');
});

test('quick add: reverse cases do not eat normal words', () => {
  assert.equal(qa('Monitor setup for sales').title, 'Monitor setup for sales');
  assert.equal(qa('Monitor setup for sales').due_date, null);
  assert.equal(qa('Email bob@company.com today').title, 'Email bob@company.com');
  assert.equal(qa('Fix issue !important').title, 'Fix issue !important'); // unknown priority kept
  assert.equal(qa('Ask @nobody about it').assignee_id, null);
  assert.equal(qa('Ask @old about it').assignee_id, null); // deactivated user
  assert.equal(qa('!high !low x').priority, 'high'); // first wins
  assert.equal(qa('   ').title, '');
});

test('recurrence: next due date incl. month-end and leap years', () => {
  assert.equal(nextDue('2026-12-31', 'daily'), '2027-01-01');
  assert.equal(nextDue('2026-12-28', 'weekly'), '2027-01-04');
  assert.equal(nextDue('2027-01-31', 'monthly'), '2027-02-28');
  assert.equal(nextDue('2028-01-31', 'monthly'), '2028-02-29');
  assert.equal(nextDue('2026-12-15', 'monthly'), '2027-01-15');
  assert.equal(nextDue(null, 'daily', '2026-03-01'), '2026-03-02');
});

test('date validation', () => {
  assert.ok(isValidDate('2028-02-29'));
  assert.ok(!isValidDate('2027-02-29'));
  assert.ok(!isValidDate('2026-13-01'));
  assert.ok(!isValidDate('26-1-1'));
  assert.ok(!isValidDate(null));
});

test('CSV cells are quoted and formula-safe', () => {
  assert.equal(csvCell('hello'), '"hello"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('=1+1'), `"'=1+1"`);
  assert.equal(csvCell('+cmd'), `"'+cmd"`);
  assert.equal(csvCell('-2'), `"'-2"`);
  assert.equal(csvCell('@SUM(A1)'), `"'@SUM(A1)"`);
  assert.equal(csvCell(null), '""');
});

test('task validation normalises input', () => {
  const t = validateTask({ title: '  Hello   world  ', labels: ['#IT', 'it', ' Ops '], checklist: [{ text: ' a ' }] }, { db: null });
  assert.equal(t.title, 'Hello world');
  assert.deepEqual(t.labels, ['it', 'ops']);
  assert.equal(t.checklist[0].text, 'a');
  assert.equal(t.checklist[0].done, false);
  assert.throws(() => validateTask({ title: '' }, {}), /Title is required/);
  assert.throws(() => validateTask(null, {}), /Invalid request/);
  assert.throws(() => validateTask([], {}), /Invalid request/);
});

test('password policy and hashing', () => {
  assert.match(passwordProblem('short1'), /at least 10/);
  assert.match(passwordProblem('password123'), /too common/);
  assert.match(passwordProblem('abcdefghijkl'), /letters and numbers/);
  assert.match(passwordProblem('ayesha12345', 'ayesha@x.io'), /email name/);
  assert.equal(passwordProblem('Correct4Horse'), null);
  const h = hashPassword('Correct4Horse');
  assert.ok(h.startsWith('scrypt$'));
  assert.ok(verifyPassword('Correct4Horse', h));
  assert.ok(!verifyPassword('correct4horse', h));
  assert.notEqual(hashPassword('Correct4Horse'), h); // salted
});

test('audit log and task history are append-only (cannot be edited or deleted)', () => {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO audit_log (action, created_at) VALUES ('x', 1)").run();
  db.prepare("INSERT INTO task_history (task_id, action, created_at) VALUES (1, 'created', 1)").run();
  assert.throws(() => db.exec("UPDATE audit_log SET action = 'y'"), /append-only/);
  assert.throws(() => db.exec('DELETE FROM audit_log'), /append-only/);
  assert.throws(() => db.exec("UPDATE task_history SET action = 'y'"), /append-only/);
  assert.throws(() => db.exec('DELETE FROM task_history'), /append-only/);
  db.close();
});

test('data survives a server restart (durable SQLite file)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asmin-'));
  const dbPath = path.join(dir, 'a.db');
  const start = async () => {
    const { app, db } = createApp({ dbPath });
    const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    return { db, server, url: `http://127.0.0.1:${server.address().port}` };
  };
  let s = await start();
  let res = await fetch(`${s.url}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'A', email: 'a@x.io', password: 'Restart12345' }) });
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const { csrf } = await res.json();
  res = await fetch(`${s.url}/api/tasks`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': csrf }, body: JSON.stringify({ title: 'Survive restart' }) });
  assert.equal(res.status, 201);
  s.server.close(); s.db.close();

  s = await start();
  res = await fetch(`${s.url}/api/tasks`, { headers: { Cookie: cookie } });
  assert.equal(res.status, 200, 'session also survives restart');
  const tasks = await res.json();
  assert.equal(tasks[0].title, 'Survive restart');
  s.server.close(); s.db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('DB_PATH: ~ means home folder, relative paths use the app folder', () => {
  assert.equal(resolveDbPath('~/asmin-data/asmin.db', '/srv/app'), path.join(os.homedir(), 'asmin-data/asmin.db'));
  assert.equal(resolveDbPath('/data/a.db', '/srv/app'), '/data/a.db');
  assert.equal(resolveDbPath('data/a.db', '/srv/app'), '/srv/app/data/a.db');
  assert.equal(resolveDbPath(':memory:', '/srv/app'), ':memory:');
});

test('DB_PATH: empty or blank falls back to the default; "~user" is not treated as home', () => {
  assert.equal(resolveDbPath(undefined, '/srv/app'), undefined);
  assert.equal(resolveDbPath('   ', '/srv/app'), undefined);
  assert.equal(resolveDbPath('~other/a.db', '/srv/app'), '/srv/app/~other/a.db');
});

test('chooseDbPath: on a host the data stays outside the app folder, even without DB_PATH', async () => {
  const { chooseDbPath } = await import('../../server/db.js');
  const appRoot = '/home/u1/domains/site/hbuilds/app';
  const home = '/home/u1';
  // The live-site bug: PORT set by the host, DB_PATH missing → must not use the app folder.
  assert.deepEqual(chooseDbPath({ env: { PORT: '3000' }, appRoot, home }).dbPath, '/home/u1/asmin-data/asmin.db');
  assert.equal(chooseDbPath({ env: { PORT: '3000' }, appRoot, home }).persistent, true);
  assert.equal(chooseDbPath({ env: { PORT: '3000', DB_PATH: '~/asmin-data/asmin.db' }, appRoot, home }).dbPath.endsWith('/asmin-data/asmin.db'), true);
  assert.equal(chooseDbPath({ env: { DB_PATH: '/srv/x.db' }, appRoot, home }).dbPath, '/srv/x.db');
  // NEGATIVE: a DB_PATH inside the app folder is reported as not safe; local runs keep the data/ default.
  const inApp = chooseDbPath({ env: { PORT: '3000', DB_PATH: 'data/asmin.db' }, appRoot, home });
  assert.equal(inApp.dbPath, '/home/u1/domains/site/hbuilds/app/data/asmin.db');
  assert.equal(inApp.persistent, false);
  assert.equal(chooseDbPath({ env: {}, appRoot, home }).dbPath, '/home/u1/asmin-data/asmin.db'); // no PORT (LiteSpeed): still safe
  // A home folder inside the app folder is never used as the safe place.
  assert.equal(chooseDbPath({ env: { PORT: '3000' }, appRoot, home: appRoot }).dbPath, undefined);
});

test('generatePassword: every generated password passes the policy (it once dropped its only digit)', async () => {
  const { generatePassword, passwordChecks } = await import('../../public/js/password.js');
  const { passwordProblem } = await import('../../server/security.js');
  for (let i = 0; i < 3000; i += 1) {
    const pw = generatePassword();
    // Phone-friendly: small letters and digits without look-alikes, in groups of four.
    assert.match(pw, /^[a-hjkmnp-z2-9]{4}-[a-hjkmnp-z2-9]{4}-[a-hjkmnp-z2-9]{4}$/);
    assert.ok(/[0-9]/.test(pw) && /[a-z]/.test(pw), pw);
    assert.ok(passwordChecks(pw, 'viewer.c736cc48@asmin.test').every((c) => c.ok), pw);
    assert.equal(passwordProblem(pw, 'viewer.c736cc48@asmin.test'), null, pw);
  }
});
