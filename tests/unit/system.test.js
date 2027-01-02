// "Keep me signed in", release detection and the admin storage check (API level).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../../server/app.js';
import { buildId, recordBoot } from '../../server/routes/system.js';
import { openDb } from '../../server/db.js';
import { totp, stepAt, hotp } from '../../server/totp.js';

const PW = 'Blue7Harbor99';
function server(opts = {}) {
  const { app, db } = createApp({ dbPath: ':memory:', ...opts });
  const srv = app.listen(0);
  const B = `http://127.0.0.1:${srv.address().port}`;
  const client = () => {
    let cookie = ''; let csrf = ''; let lastCookie = '';
    const call = async (method, url, body) => {
      const r = await fetch(B + url, { method, headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
      const sc = r.headers.get('set-cookie'); if (sc) { cookie = sc.split(';')[0]; lastCookie = sc; }
      const text = await r.text();
      let json = null; try { json = JSON.parse(text); } catch { json = text; }
      if (json?.csrf) csrf = json.csrf;
      return { status: r.status, body: json };
    };
    return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b), setCookie: () => lastCookie };
  };
  return { db, client, close: () => srv.close() };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('"Keep me signed in" survives an idle gap that ends a normal session, with a 30-day cookie', async () => {
  const s = server({ idleTimeoutMs: 150, rememberIdleMs: 60_000 });
  try {
    const a = s.client();
    await a.post('/api/setup', { name: 'Ann Admin', email: 'boss@x.io', password: PW });
    assert.match(a.setCookie(), /Max-Age=2592000/); // setup keeps the first admin signed in
    const normal = s.client();
    assert.equal((await normal.post('/api/auth/login', { email: 'boss@x.io', password: PW })).status, 200);
    assert.doesNotMatch(normal.setCookie(), /Max-Age/); // browser-session cookie: closing the browser signs out
    const kept = s.client();
    assert.equal((await kept.post('/api/auth/login', { email: 'boss@x.io', password: PW, remember: true })).status, 200);
    assert.match(kept.setCookie(), /Max-Age=2592000/);
    await wait(250);
    // NEGATIVE: the normal session ended after the idle limit…
    assert.equal((await normal.get('/api/auth/me')).status, 401);
    // …while the remembered one is still signed in.
    assert.equal((await kept.get('/api/auth/me')).status, 200);
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE remember = 1').get().n >= 1, true);
  } finally { s.close(); }
});

test('NEGATIVE: "remember" must be exactly true; strings do not extend the session', async () => {
  const s = server();
  try {
    await s.client().post('/api/setup', { name: 'Ann Admin', email: 'boss@x.io', password: PW });
    const c = s.client();
    await c.post('/api/auth/login', { email: 'boss@x.io', password: PW, remember: 'yes' });
    assert.doesNotMatch(c.setCookie(), /Max-Age/); // only a real true remembers
    // Signing out ends even a remembered session.
    const k = s.client();
    await k.post('/api/auth/login', { email: 'boss@x.io', password: PW, remember: true });
    assert.equal((await k.post('/api/auth/logout')).status, 200);
    assert.equal((await k.get('/api/auth/me')).status, 401);
  } finally { s.close(); }
});

test('"Keep me signed in" carries through the two-step code', async () => {
  const s = server();
  try {
    const a = s.client();
    await a.post('/api/setup', { name: 'Ann Admin', email: 'boss@x.io', password: PW });
    const { secret } = (await a.post('/api/auth/2fa/setup', { password: PW })).body;
    assert.equal((await a.post('/api/auth/2fa/enable', { code: hotp(secret, stepAt() - 1) })).status, 200);
    const c = s.client();
    const step1 = await c.post('/api/auth/login', { email: 'boss@x.io', password: PW, remember: true });
    assert.equal(step1.body.twoFactor, true);
    assert.equal((await c.post('/api/auth/2fa', { ticket: step1.body.ticket, code: totp(secret) })).status, 200);
    assert.match(c.setCookie(), /Max-Age=2592000/);
  } finally { s.close(); }
});

test('setting up two-step sign-in allows a phone clock up to a minute off; further off is refused', async () => {
  const s = server();
  try {
    const a = s.client();
    await a.post('/api/setup', { name: 'Ann Admin', email: 'boss@x.io', password: PW });
    const { secret } = (await a.post('/api/auth/2fa/setup', { password: PW })).body;
    assert.equal((await a.post('/api/auth/2fa/enable', { code: hotp(secret, stepAt() - 4) })).status, 400, '2 minutes off');
    assert.equal((await a.post('/api/auth/2fa/enable', { code: hotp(secret, stepAt() + 2) })).status, 200, '1 minute ahead');
  } finally { s.close(); }
});

test('version: a build id from the front-end files, changing when a file changes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opsly-build-'));
  fs.writeFileSync(path.join(dir, 'a.js'), 'one');
  const first = buildId(dir);
  assert.match(first, /^[0-9a-f]{12}$/);
  assert.equal(buildId(dir), first);
  fs.writeFileSync(path.join(dir, 'a.js'), 'two');
  assert.notEqual(buildId(dir), first);
  const s = server();
  try {
    const v = await s.client().get('/api/version');
    assert.equal(v.status, 200);
    assert.match(v.body.build, /^[0-9a-f]{12}$/);
  } finally { s.close(); fs.rmSync(dir, { recursive: true }); }
});

test('storage: admins see where the data lives and how many starts it survived; others cannot', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opsly-db-'));
  const file = path.join(dir, 'asmin.db');
  try {
    const db = openDb(file);
    assert.equal(recordBoot(db, 1000), 1);
    assert.equal(recordBoot(db, 2000), 2);
    db.close();
    const s = server({ dbPath: file, storageInfo: { persistent: true } });
    try {
      const a = s.client();
      await a.post('/api/setup', { name: 'Ann Admin', email: 'boss@x.io', password: PW });
      const st = (await a.get('/api/system/storage')).body;
      assert.equal(st.dbPath, file);
      assert.equal(st.persistent, true);
      assert.equal(st.restarts, 2);
      assert.equal(st.firstStart, 1000);
      assert.ok(st.sizeBytes > 0);
      await a.post('/api/users', { name: 'Mo Member', email: 'mo@x.io', password: 'Green9Valley11', role: 'member' });
      const m = s.client();
      await m.post('/api/auth/login', { email: 'mo@x.io', password: 'Green9Valley11' });
      assert.equal((await m.get('/api/system/storage')).status, 403);
      assert.equal((await s.client().get('/api/system/storage')).status, 401);
    } finally { s.close(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('front-end files load from a per-release address that may be cached for good', async () => {
  const { app } = createApp({ dbPath: ':memory:' });
  const srv = app.listen(0);
  const B = `http://127.0.0.1:${srv.address().port}`;
  try {
    const { build } = await (await fetch(`${B}/api/version`)).json();
    const page = await fetch(`${B}/`);
    assert.equal(page.headers.get('cache-control'), 'no-cache');
    const html = await page.text();
    assert.ok(html.includes(`src="/b/${build}/js/main.js"`), html);
    assert.ok(html.includes(`href="/b/${build}/css/app.css"`));
    assert.ok(!html.includes('src="/js/main.js"'));
    assert.equal(await (await fetch(`${B}/index.html`)).text(), html);
    const js = await fetch(`${B}/b/${build}/js/views/expenses.js`);
    assert.equal(js.status, 200);
    assert.match(js.headers.get('cache-control'), /max-age=31536000.*immutable/);
    assert.match(await js.text(), /xp-receipts-field/);
  } finally { srv.close(); }
});

test('NEGATIVE: an old release address gets the current file but is not cached; no escaping the folder', async () => {
  const { app } = createApp({ dbPath: ':memory:' });
  const srv = app.listen(0);
  const B = `http://127.0.0.1:${srv.address().port}`;
  try {
    const old = await fetch(`${B}/b/000000000000/js/main.js`);
    assert.equal(old.status, 200);
    assert.equal(old.headers.get('cache-control'), 'no-cache');
    for (const p of ['/b/x/../../server/app.js', '/b/x/%2e%2e/%2e%2e/server/app.js', '/b/x/%2e%2e/%2e%2e/package.json']) {
      const r = await fetch(B + p);
      assert.notEqual(r.status, 200, p);
    }
  } finally { srv.close(); }
});

test('database backup: admins download a complete, openable copy; /api/version shows a stable data id', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opsly-dl-'));
  const file = path.join(dir, 'asmin.db');
  const db0 = openDb(file); recordBoot(db0); db0.close();
  const { app } = createApp({ dbPath: file, storageInfo: { persistent: true } });
  const srv = app.listen(0);
  const B = `http://127.0.0.1:${srv.address().port}`;
  try {
    const r = await fetch(`${B}/api/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Ann Admin', email: 'boss@x.io', password: PW }) });
    const cookie = r.headers.get('set-cookie').split(';')[0];
    const v = await (await fetch(`${B}/api/version`)).json();
    assert.match(v.data.id, /^[0-9a-f]{12}$/);
    assert.equal(v.data.safe, true);
    assert.equal(JSON.stringify(v).includes(dir), false, 'no paths in the public answer');
    const dl = await fetch(`${B}/api/system/backup`, { headers: { cookie } });
    assert.equal(dl.status, 200);
    assert.match(dl.headers.get('content-disposition'), /opsly-backup-\d{4}-\d{2}-\d{2}\.db/);
    const out = path.join(dir, 'downloaded.db');
    fs.writeFileSync(out, Buffer.from(await dl.arrayBuffer()));
    const copy = openDb(out);
    assert.equal(copy.prepare('SELECT email FROM users').get().email, 'boss@x.io');
    assert.equal(copy.prepare("SELECT value FROM settings WHERE key='data_id'").get().value, v.data.id);
    assert.ok(copy.prepare("SELECT 1 FROM audit_log WHERE action='backup.downloaded'").get() === undefined, 'the copy is taken before its own audit entry');
    copy.close();
  } finally { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('NEGATIVE: members and signed-out visitors cannot download the database', async () => {
  const { app } = createApp({ dbPath: ':memory:' });
  const srv = app.listen(0);
  const B = `http://127.0.0.1:${srv.address().port}`;
  const post = (u, body, cookie = '', csrf = '') => fetch(B + u, { method: 'POST', headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf }, body: JSON.stringify(body) });
  try {
    const a = await post('/api/setup', { name: 'Ann Admin', email: 'boss@x.io', password: PW });
    const ac = a.headers.get('set-cookie').split(';')[0]; const { csrf } = await a.json();
    assert.equal((await post('/api/users', { name: 'Mo Member', email: 'mo@x.io', password: 'Green9Valley11', role: 'member' }, ac, csrf)).status, 201);
    const m = await post('/api/auth/login', { email: 'mo@x.io', password: 'Green9Valley11' });
    const mc = m.headers.get('set-cookie').split(';')[0];
    assert.equal((await fetch(`${B}/api/system/backup`, { headers: { cookie: mc } })).status, 403);
    assert.equal((await fetch(`${B}/api/system/backup`)).status, 401);
  } finally { srv.close(); }
});
