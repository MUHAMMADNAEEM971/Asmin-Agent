// Super Admin rules, login history, signed-in devices and unlock: positive and negative cases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../../server/app.js';
import { openDb } from '../../server/db.js';
import { hashPassword } from '../../server/security.js';
import { describeDevice } from '../../server/routes/security.js';

const PW = 'Blue7Harbor99';
const PW2 = 'Green9Valley11';
async function setup() {
  const { app, db } = createApp({ dbPath: ':memory:' });
  const srv = app.listen(0);
  const B = `http://127.0.0.1:${srv.address().port}`;
  const client = (ua = 'Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537') => {
    let cookie = ''; let csrf = '';
    const call = async (method, url, body) => {
      const r = await fetch(B + url, { method, headers: { 'content-type': 'application/json', 'user-agent': ua, cookie, 'x-csrf-token': csrf }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
      const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
      const type = r.headers.get('content-type') ?? '';
      const out = type.includes('json') ? await r.json() : await r.text();
      if (out?.csrf) csrf = out.csrf;
      return { status: r.status, body: out };
    };
    return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b), patch: (u, b) => call('PATCH', u, b), del: (u) => call('DELETE', u) };
  };
  const owner = client();
  await owner.post('/api/setup', { name: 'Olive Owner', email: 'owner@x.io', password: PW });
  const add = async (role, email) => {
    const r = await owner.post('/api/users', { name: `${role} ${email}`, email, password: PW2, role });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body;
  };
  const signIn = async (email, ua) => { const c = client(ua); const r = await c.post('/api/auth/login', { email, password: PW2 }); assert.equal(r.status, 200); return c; };
  return { db, client, owner, add, signIn, close: () => srv.close() };
}

test('the setup account is Super Admin; only Super Admins add, change, switch off or reset admins', async () => {
  const s = await setup();
  try {
    const me = (await s.owner.get('/api/auth/me')).body.user;
    assert.equal(me.superAdmin, true);
    const adminB = await s.add('admin', 'b@x.io');
    assert.equal(adminB.superAdmin, false);
    const mgr = await s.add('manager', 'm@x.io');
    const b = await s.signIn('b@x.io');
    // A plain admin manages managers and employees...
    assert.equal((await b.post('/api/users', { name: 'Emp One', email: 'e1@x.io', password: PW2, role: 'member' })).status, 201);
    assert.equal((await b.patch(`/api/users/${mgr.id}`, { role: 'member' })).status, 200);
    // ...the Super Admin manages admins and can hand over Super Admin.
    assert.equal((await s.owner.patch(`/api/users/${mgr.id}`, { role: 'admin' })).status, 200);
    const r = await s.owner.post(`/api/users/${adminB.id}/super-admin`, { grant: true });
    assert.equal(r.status, 200);
    assert.equal(r.body.superAdmin, true);
    // With two Super Admins, the owner may step down.
    assert.equal((await s.owner.post(`/api/users/${me.id}/super-admin`, { grant: false })).status, 200);
    assert.ok(s.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'user.super_admin_granted'").get().n === 1);
  } finally { s.close(); }
});

test('NEGATIVE Super Admin: a plain admin cannot touch admins; the last Super Admin cannot be removed', async () => {
  const s = await setup();
  try {
    const me = (await s.owner.get('/api/auth/me')).body.user;
    const adminB = await s.add('admin', 'b@x.io');
    const adminC = await s.add('admin', 'c@x.io');
    const mgr = await s.add('manager', 'm@x.io');
    const b = await s.signIn('b@x.io');
    assert.equal((await b.post('/api/users', { name: 'Sneaky', email: 's@x.io', password: PW2, role: 'admin' })).status, 403);
    assert.equal((await b.patch(`/api/users/${mgr.id}`, { role: 'admin' })).status, 403, 'promote to admin');
    assert.equal((await b.patch(`/api/users/${adminC.id}`, { role: 'member' })).status, 403, 'demote an admin');
    assert.equal((await b.patch(`/api/users/${adminC.id}`, { active: false })).status, 403, 'switch off an admin');
    assert.equal((await b.patch(`/api/users/${me.id}`, { active: false })).status, 403, 'switch off the owner');
    assert.equal((await b.post(`/api/users/${adminC.id}/reset-password`, { password: 'Purple4Ocean77' })).status, 403);
    assert.equal((await b.post(`/api/users/${adminB.id}/super-admin`, { grant: true })).status, 403, 'cannot make themselves Super Admin');
    assert.equal((await b.patch(`/api/users/${me.id}`, { name: 'Renamed' })).status, 403);
    // The only Super Admin cannot step down, be demoted or be switched off.
    assert.equal((await s.owner.post(`/api/users/${me.id}/super-admin`, { grant: false })).status, 400);
    assert.equal((await s.owner.post(`/api/users/${mgr.id}/super-admin`, { grant: true })).status, 400, 'must be an admin first');
    assert.equal(s.db.prepare('SELECT super_admin FROM users WHERE id = ?').get(me.id).super_admin, 1);
    assert.ok(s.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'access.denied'").get().n >= 7);
  } finally { s.close(); }
});

test('upgrade: an existing company gets its earliest admin as Super Admin, and only one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opsly-v9-'));
  const file = path.join(dir, 'a.db');
  const db = openDb(file);
  db.exec('PRAGMA user_version = 8');
  db.prepare('UPDATE users SET super_admin = 0').run();
  const ins = db.prepare('INSERT INTO users (email, name, password_hash, role, created_at) VALUES (?,?,?,?,?)');
  ins.run('m@x.io', 'Manager first', hashPassword(PW), 'manager', 1);
  ins.run('a1@x.io', 'First admin', hashPassword(PW), 'admin', 2);
  ins.run('a2@x.io', 'Second admin', hashPassword(PW), 'admin', 3);
  db.close();
  const again = openDb(file);
  assert.deepEqual(again.prepare('SELECT email FROM users WHERE super_admin = 1').all().map((r) => r.email), ['a1@x.io']);
  again.close();
  const third = openDb(file);
  assert.equal(third.prepare('SELECT COUNT(*) n FROM users WHERE super_admin = 1').get().n, 1, 'reopening does not add more');
  third.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('login history, devices, sign out other devices, and unlock', async () => {
  const s = await setup();
  try {
    const mem = await s.add('member', 'mem@x.io');
    const bad = s.client();
    assert.equal((await bad.post('/api/auth/login', { email: 'mem@x.io', password: 'Wrong1Password' })).status, 401);
    await bad.post('/api/auth/login', { email: 'nobody@x.io', password: 'Wrong1Password' });
    const phone = await s.signIn('mem@x.io', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1');
    const laptop = await s.signIn('mem@x.io', 'Mozilla/5.0 (Macintosh; Mac OS X 14) Firefox/121.0');
    // Own history and devices.
    const mine = (await laptop.get('/api/me/logins')).body;
    assert.ok(mine.some((r) => r.result === 'Signed in' && r.device === 'Safari on iPhone'));
    assert.ok(mine.some((r) => r.result === 'Wrong password'));
    assert.ok(!mine.some((r) => r.email === 'nobody@x.io'), 'not other people\'s attempts');
    let devices = (await laptop.get('/api/me/sessions')).body;
    assert.equal(devices.length, 2);
    assert.equal(devices.find((d) => d.current).device, 'Firefox on Mac');
    const phoneRow = devices.find((d) => !d.current);
    devices = (await laptop.del(`/api/me/sessions/${phoneRow.id}`)).body;
    assert.equal(devices.length, 1);
    assert.equal((await phone.get('/api/auth/me')).status, 401, 'the phone is signed out');
    // Admin view: everyone's history, filters, export, summary.
    const all = (await s.owner.get('/api/security/logins')).body;
    assert.ok(all.some((r) => r.email === 'nobody@x.io' && r.result === 'No such account'));
    assert.ok((await s.owner.get('/api/security/logins?result=failed')).body.every((r) => !r.ok));
    assert.ok((await s.owner.get(`/api/security/logins?user=${mem.id}`)).body.every((r) => r.user?.id === mem.id));
    const csv = await s.owner.get('/api/security/logins/export?format=csv');
    assert.match(csv.body, /"Time \(UTC\)","Person","Email","Result"/);
    const sum = (await s.owner.get('/api/security/summary')).body;
    assert.ok(sum.failed24h >= 2);
    assert.deepEqual(sum.superAdmins.map((u) => u.name), ['Olive Owner']);
    // Lock the account with 5 wrong passwords, then unlock it.
    for (let i = 0; i < 5; i += 1) await bad.post('/api/auth/login', { email: 'mem@x.io', password: 'Wrong1Password' });
    assert.equal((await s.owner.get('/api/security/summary')).body.locked.length, 1);
    assert.equal((await s.owner.post(`/api/users/${mem.id}/unlock`)).status, 200);
    assert.equal((await s.client().post('/api/auth/login', { email: 'mem@x.io', password: PW2 })).status, 200);
    // Sign out all of someone's devices.
    assert.equal((await s.owner.post(`/api/users/${mem.id}/sign-out`)).body.signedOut >= 1, true);
    assert.equal((await laptop.get('/api/auth/me')).status, 401);
    assert.equal(describeDevice('Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile'), 'Chrome on Android');
  } finally { s.close(); }
});

test('NEGATIVE security: members see only their own; others\' devices cannot be signed out; plain admins cannot unlock admins', async () => {
  const s = await setup();
  try {
    await s.add('member', 'mem@x.io');
    const adminB = await s.add('admin', 'b@x.io');
    const mem = await s.signIn('mem@x.io');
    assert.equal((await mem.get('/api/security/logins')).status, 403);
    assert.equal((await mem.get('/api/security/summary')).status, 403);
    assert.equal((await mem.get(`/api/users/${adminB.id}/sessions`)).status, 403);
    const ownerSessions = (await s.owner.get('/api/me/sessions')).body;
    assert.equal((await mem.del(`/api/me/sessions/${ownerSessions[0].id}`)).status, 404, 'someone else\'s device');
    const myCurrent = (await mem.get('/api/me/sessions')).body.find((d) => d.current);
    assert.equal((await mem.del(`/api/me/sessions/${myCurrent.id}`)).status, 400, 'not the current one');
    const b = await s.signIn('b@x.io');
    const owner = (await s.owner.get('/api/auth/me')).body.user;
    assert.equal((await b.post(`/api/users/${owner.id}/sign-out`)).status, 403);
    assert.equal((await b.post(`/api/users/${owner.id}/unlock`)).status, 403);
    assert.equal((await s.owner.get('/api/security/logins?result=maybe')).status, 400);
    assert.equal((await s.owner.get('/api/security/logins/export?format=pdf')).status, 400);
  } finally { s.close(); }
});
