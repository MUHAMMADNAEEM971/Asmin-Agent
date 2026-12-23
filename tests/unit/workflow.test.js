// Time limits, approvals and attachment checks at the domain level (no browser).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slaInfo, validateTask } from '../../server/tasks.js';
import { checkUpload, cleanFilename } from '../../server/routes/attachments.js';
import { createApp } from '../../server/app.js';

const H = 3600_000;

test('slaInfo: ok, warn, late, met and missed', () => {
  const created = 1_000_000_000_000;
  const base = { created_at: created, status: 'todo', sla_start_minutes: 60, sla_done_minutes: 240 };
  const at = (ms, extra = {}) => slaInfo({ ...base, ...extra }, created + ms).map((e) => `${e.kind}:${e.state}`).join(' ');
  assert.equal(at(10 * 60_000), 'start:ok done:ok');
  assert.equal(at(50 * 60_000), 'start:warn done:ok');
  assert.equal(at(2 * H), 'start:late done:ok');
  assert.equal(at(5 * H), 'start:late done:late');
  assert.equal(at(5 * H, { status: 'in_progress', started_at: created + 30 * 60_000 }), 'start:met done:late');
  assert.equal(at(5 * H, { status: 'done', started_at: created + 2 * H, completed_at: created + 3 * H }), 'start:missed done:met');
  assert.equal(slaInfo({ created_at: created, status: 'todo' }), null);
  assert.equal(slaInfo({ ...base, deleted_at: 1 }), null);
});

test('validateTask: time limit ranges', () => {
  assert.equal(validateTask({ title: 'x', sla_done_minutes: 60 }).sla_done_minutes, 60);
  assert.equal(validateTask({ title: 'x', sla_done_minutes: '' }).sla_done_minutes, null);
  assert.throws(() => validateTask({ title: 'x', sla_done_minutes: 4 }), /between 5 minutes/);
  assert.throws(() => validateTask({ title: 'x', sla_start_minutes: 1.5 }), /between 5 minutes/);
});

test('attachments: names are cleaned and content must match the type', () => {
  assert.equal(cleanFilename('../../etc/passwd.txt'), 'passwd.txt');
  assert.equal(cleanFilename('C:\\Users\\me\\a"b<c>.pdf'), 'abc.pdf');
  assert.equal(cleanFilename('..'), '');
  assert.equal(cleanFilename(`${'x'.repeat(300)}.png`).length, 150);
  const b64 = (s) => Buffer.from(s).toString('base64');
  assert.equal(checkUpload({ filename: 'a.pdf', data: b64('%PDF-1.7 ...') }).mime, 'application/pdf');
  assert.throws(() => checkUpload({ filename: 'a.pdf', data: b64('hello') }), /does not look like a \.pdf/);
  assert.throws(() => checkUpload({ filename: 'a.svg', data: b64('<svg/>') }), /not allowed/);
  assert.throws(() => checkUpload({ filename: 'a.txt', data: Buffer.from([0x41, 0, 0x42]).toString('base64') }), /does not look like/);
  assert.throws(() => checkUpload({ filename: 'a.txt', data: '' }), /empty/);
});

test('late filter and approval rule through the API', async () => {
  const { app, db } = createApp({ dbPath: ':memory:' });
  const srv = app.listen(0);
  const B = `http://127.0.0.1:${srv.address().port}`;
  let cookie = ''; let csrf = '';
  const call = async (method, url, body) => {
    const r = await fetch(B + url, { method, headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const json = await r.json(); if (json?.csrf) csrf = json.csrf;
    return { status: r.status, body: json };
  };
  try {
    await call('POST', '/api/setup', { name: 'Ann Admin', email: 'boss@x.io', password: 'Blue7Harbor99' });
    const late = (await call('POST', '/api/tasks', { title: 'Late one', sla_start_minutes: 60 })).body;
    const fine = (await call('POST', '/api/tasks', { title: 'Fine one', sla_start_minutes: 60 })).body;
    db.prepare('UPDATE tasks SET created_at = ? WHERE id = ?').run(Date.now() - 3 * H, late.id);
    const list = (await call('GET', '/api/tasks?flag=late')).body;
    const ids = (list.tasks ?? list).map((t) => t.id);
    assert.deepEqual(ids, [late.id]);
    assert.ok(!ids.includes(fine.id));
    const row = (await call('GET', `/api/tasks/${late.id}`)).body.task;
    assert.equal(row.sla[0].state, 'late');
  } finally { srv.close(); }
});

test('storage warning: admins are told when the database could be wiped by an update; members and safe setups are not', async () => {
  const run = async (storageAtRisk) => {
    const { app } = createApp({ dbPath: ':memory:', storageAtRisk });
    const srv = app.listen(0);
    const B = `http://127.0.0.1:${srv.address().port}`;
    let cookie = ''; let csrf = '';
    const call = async (method, url, body) => {
      const r = await fetch(B + url, { method, headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
      const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
      const json = await r.json(); if (json?.csrf) csrf = json.csrf;
      return json;
    };
    try {
      await call('POST', '/api/setup', { name: 'Ann Admin', email: 'boss@x.io', password: 'Blue7Harbor99' });
      const admin = (await call('GET', '/api/auth/me')).user;
      await call('POST', '/api/users', { name: 'Mo Member', email: 'mo@x.io', password: 'Green9Valley11', role: 'member' });
      cookie = ''; csrf = '';
      await call('POST', '/api/auth/login', { email: 'mo@x.io', password: 'Green9Valley11' });
      const member = (await call('GET', '/api/auth/me')).user;
      return { admin, member };
    } finally { srv.close(); }
  };
  const risky = await run(true);
  assert.equal(risky.admin.storageAtRisk, true);
  assert.equal(risky.member.storageAtRisk, undefined);
  const safe = await run(false);
  assert.equal(safe.admin.storageAtRisk, undefined);
});
