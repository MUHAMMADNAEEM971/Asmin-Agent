// The "Set up Opsly appears again after an update" bug, end to end: real server processes,
// a home folder, build folders that are replaced like Hostinger does, and no PORT setting.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { chooseDbPath, openDb } from '../../server/db.js';
import { rescueDatabase, inspectDatabase, findAppFolderDatabases, startDailyBackups, listBackups } from '../../server/storage.js';
import { hashPassword } from '../../server/security.js';

const repo = path.join(import.meta.dirname, '..', '..');
const PW = 'Blue7Harbor99';

/** A copy of the app as a host would deploy it: server/, public/, package.json; node_modules linked. */
function makeBuild(parent, name) {
  const dir = path.join(parent, name);
  fs.mkdirSync(dir, { recursive: true });
  for (const d of ['server', 'public']) fs.cpSync(path.join(repo, d), path.join(dir, d), { recursive: true });
  fs.copyFileSync(path.join(repo, 'package.json'), path.join(dir, 'package.json'));
  fs.symlinkSync(path.join(repo, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  return dir;
}

const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });

/** Starts server/index.js like LiteSpeed does: no PORT, no DB_PATH. LISTEN only picks a free port. */
async function start(appDir, home) {
  const port = await freePort();
  // PORT is deliberately NOT set (the host bug). A tiny preload makes listen(3000) use a free port.
  const preload = path.join(home, `listen-${port}.cjs`);
  fs.writeFileSync(preload, `const net=require('node:net');const o=net.Server.prototype.listen;net.Server.prototype.listen=function(p,...a){if(p===3000)return o.call(this,${port},'127.0.0.1',...a.filter(x=>typeof x==='function'));return o.call(this,p,...a);};`);
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  delete env.PORT; delete env.DB_PATH; delete env.HOST;
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '-r', preload, path.join(appDir, 'server', 'index.js')], { env, cwd: appDir, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const B = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i += 1) {
    try { await fetch(`${B}/api/version`); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  const stop = () => new Promise((r) => { child.once('exit', r); child.kill('SIGTERM'); });
  return { B, stop, log: () => log };
}

async function api(B, method, url, body, cookie = '', csrf = '') {
  const r = await fetch(B + url, { method, headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie');
  return { status: r.status, body: await r.json().catch(() => null), cookie: sc ? sc.split(';')[0] : cookie };
}

test('chooseDbPath: the data stays outside the app folder whether or not the host sets PORT', () => {
  const appRoot = '/home/u1/domains/site/hbuilds/app';
  const home = '/home/u1';
  // The live bug: no PORT (LiteSpeed) and no DB_PATH used to mean data/ inside the app.
  assert.equal(chooseDbPath({ env: {}, appRoot, home }).dbPath, '/home/u1/asmin-data/asmin.db');
  assert.equal(chooseDbPath({ env: {}, appRoot, home }).persistent, true);
  assert.equal(chooseDbPath({ env: { PORT: '3000' }, appRoot, home }).dbPath, '/home/u1/asmin-data/asmin.db');
  // NEGATIVE: DB_PATH inside the app is reported unsafe; a home inside the app is never used.
  assert.equal(chooseDbPath({ env: { DB_PATH: 'data/asmin.db' }, appRoot, home }).persistent, false);
  assert.equal(chooseDbPath({ env: {}, appRoot, home: appRoot }).dbPath, undefined);
});

test('first admin once; sign out/in; restart; new deploy in a fresh build folder: same account, data and session', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opsly-deploy-'));
  const home = path.join(root, 'home'); fs.mkdirSync(home);
  const builds = path.join(root, 'domains', 'site', 'hbuilds');
  let s = await start(makeBuild(builds, 'b1'), home);
  try {
    // 1. First admin.
    assert.equal((await api(s.B, 'GET', '/api/setup/status')).body.needsSetup, true);
    let r = await api(s.B, 'POST', '/api/setup', { name: 'Ann Admin', email: 'boss@x.io', password: PW });
    assert.equal(r.status, 201);
    const setupCsrf = r.body.csrf; let cookie = r.cookie;
    r = await api(s.B, 'POST', '/api/tasks', { title: 'Survives deploys' }, cookie, setupCsrf);
    assert.equal(r.status, 201);
    // A second setup is refused.
    assert.equal((await api(s.B, 'POST', '/api/setup', { name: 'Eve', email: 'eve@x.io', password: PW })).status, 409);
    // 2. Sign out and back in.
    await api(s.B, 'POST', '/api/auth/logout', {}, cookie, setupCsrf);
    assert.equal((await api(s.B, 'GET', '/api/auth/me', null, cookie)).status, 401);
    r = await api(s.B, 'POST', '/api/auth/login', { email: 'boss@x.io', password: PW, remember: true });
    assert.equal(r.status, 200); cookie = r.cookie;
    const v1 = (await api(s.B, 'GET', '/api/version')).body.data;
    assert.equal(v1.safe, true);
    assert.equal(v1.starts, 1);
    // 3. Restart (same build).
    await s.stop();
    s = await start(path.join(builds, 'b1'), home);
    assert.equal((await api(s.B, 'GET', '/api/setup/status')).body.needsSetup, false);
    assert.equal((await api(s.B, 'GET', '/api/auth/me', null, cookie)).status, 200, 'session survives a restart');
    // 4. New deploy: a new build folder, the old one deleted (as Hostinger replaces it).
    await s.stop();
    fs.rmSync(path.join(builds, 'b1'), { recursive: true, force: true });
    s = await start(makeBuild(builds, 'b2'), home);
    assert.equal((await api(s.B, 'GET', '/api/setup/status')).body.needsSetup, false, s.log());
    assert.equal((await api(s.B, 'GET', '/api/auth/me', null, cookie)).status, 200, 'session survives a deploy');
    const tasks = (await api(s.B, 'GET', '/api/tasks', null, cookie)).body;
    assert.ok(tasks.some((t) => t.title === 'Survives deploys'));
    const v2 = (await api(s.B, 'GET', '/api/version')).body.data;
    assert.equal(v2.id, v1.id, 'same database');
    assert.equal(v2.starts, 3);
    assert.ok(fs.existsSync(path.join(home, 'asmin-data', 'asmin.db')));
    assert.equal(listBackups(path.join(home, 'asmin-data', 'asmin.db')).length, 1, 'a daily backup exists');
    assert.ok(!fs.existsSync(path.join(builds, 'b2', 'data')), 'nothing is stored in the app folder');
  } finally { await s.stop(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('rescue: a database left in an older build folder by the old version is copied to the safe place, untouched', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opsly-rescue-'));
  const home = path.join(root, 'home'); fs.mkdirSync(home);
  const builds = path.join(root, 'hbuilds');
  const old = makeBuild(builds, 'old');
  // The old version wrote here (inside the app folder).
  const legacy = openDb(path.join(old, 'data', 'asmin.db'));
  legacy.prepare('INSERT INTO users (email, name, password_hash, role, created_at) VALUES (?,?,?,?,?)').run('boss@x.io', 'Ann Admin', hashPassword(PW), 'admin', Date.now());
  legacy.prepare('INSERT INTO tasks (title, created_by, created_at, updated_at) VALUES (?,?,?,?)').run('Old task', 1, Date.now(), Date.now());
  legacy.close();
  fs.mkdirSync(path.join(old, 'data', 'attachments', 'ab'), { recursive: true });
  fs.writeFileSync(path.join(old, 'data', 'attachments', 'ab', 'file'), 'receipt');
  const before = fs.readFileSync(path.join(old, 'data', 'asmin.db'));

  const s = await start(makeBuild(builds, 'new'), home);
  try {
    assert.equal((await api(s.B, 'GET', '/api/setup/status')).body.needsSetup, false, s.log());
    const r = await api(s.B, 'POST', '/api/auth/login', { email: 'boss@x.io', password: PW });
    assert.equal(r.status, 200);
    assert.ok((await api(s.B, 'GET', '/api/tasks', null, r.cookie)).body.some((t) => t.title === 'Old task'));
    assert.match(s.log(), /recovered the database from/);
    assert.equal(fs.readFileSync(path.join(home, 'asmin-data', 'attachments', 'ab', 'file'), 'utf8'), 'receipt');
    assert.deepEqual(fs.readFileSync(path.join(old, 'data', 'asmin.db')), before, 'original untouched');
  } finally { await s.stop(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('NEGATIVE: rescue never replaces a database that has accounts, ignores other apps, and keeps an empty one aside', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opsly-rescue-neg-'));
  try {
    const mk = (file, email) => { const db = openDb(file); if (email) db.prepare('INSERT INTO users (email, name, password_hash, role, created_at) VALUES (?,?,?,?,?)').run(email, 'X', 'x', 'admin', Date.now()); db.close(); };
    const builds = path.join(root, 'hbuilds');
    const app = path.join(builds, 'cur'); fs.mkdirSync(app, { recursive: true }); fs.writeFileSync(path.join(app, 'package.json'), '{"name":"opsly"}');
    const other = path.join(builds, 'someone-else'); fs.mkdirSync(path.join(other, 'data'), { recursive: true });
    fs.writeFileSync(path.join(other, 'package.json'), '{"name":"not-opsly"}');
    mk(path.join(other, 'data', 'asmin.db'), 'stranger@x.io');
    assert.deepEqual(findAppFolderDatabases(app), [], 'another app is never a source');

    const oldApp = path.join(builds, 'older'); fs.mkdirSync(path.join(oldApp, 'data'), { recursive: true });
    fs.writeFileSync(path.join(oldApp, 'package.json'), '{"name":"opsly"}');
    mk(path.join(oldApp, 'data', 'asmin.db'), 'old@x.io');
    const target = path.join(root, 'home', 'asmin-data', 'asmin.db');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    mk(target, 'current@x.io');
    assert.equal(rescueDatabase({ target, appRoot: app, log: () => {} }).action, 'kept');
    const db = openDb(target); assert.equal(db.prepare('SELECT email FROM users').get().email, 'current@x.io'); db.close();

    // An empty database (setup page) is set aside, not deleted, and the old data comes in.
    const t2 = path.join(root, 'home2', 'asmin-data', 'asmin.db');
    fs.mkdirSync(path.dirname(t2), { recursive: true });
    mk(t2, null);
    assert.equal(rescueDatabase({ target: t2, appRoot: app, log: () => {}, now: 42 }).action, 'recovered');
    assert.ok(fs.existsSync(`${t2}.empty-42.bak`));
    const d2 = openDb(t2); assert.equal(d2.prepare('SELECT email FROM users').get().email, 'old@x.io'); d2.close();
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('daily backups: one per day, only once there are accounts, newest 14 kept', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opsly-bak-'));
  try {
    const file = path.join(root, 'asmin.db');
    const db = openDb(file);
    let t = Date.UTC(2026, 0, 1);
    const b = startDailyBackups(db, file, { keep: 3, now: () => t, log: () => {} });
    assert.equal(listBackups(file).length, 0, 'NEGATIVE: no backup of an empty database');
    db.prepare('INSERT INTO users (email, name, password_hash, role, created_at) VALUES (?,?,?,?,?)').run('a@x.io', 'A', 'x', 'admin', 1);
    for (let i = 0; i < 5; i += 1) { b.runNow(); b.runNow(); t += 86400000; }
    b.stop();
    assert.deepEqual(listBackups(file).map((x) => x.name), ['opsly-2026-01-05.db', 'opsly-2026-01-04.db', 'opsly-2026-01-03.db']);
    db.close();
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('rescue prefers a database with real work over a newer one holding only a fresh admin', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opsly-rank-'));
  try {
    const builds = path.join(root, 'hbuilds');
    const mkApp = (n) => { const d = path.join(builds, n); fs.mkdirSync(path.join(d, 'data'), { recursive: true }); fs.writeFileSync(path.join(d, 'package.json'), '{"name":"opsly"}'); return d; };
    const older = mkApp('older'); const newer = mkApp('newer'); const cur = mkApp('cur');
    const a = openDb(path.join(older, 'data', 'asmin.db'));
    a.prepare('INSERT INTO users (email, name, password_hash, role, created_at) VALUES (?,?,?,?,?)').run('real@x.io', 'R', 'x', 'admin', 1);
    a.prepare('INSERT INTO tasks (title, created_by, created_at, updated_at) VALUES (?,?,?,?)').run('Real work', 1, 1, 1);
    a.close();
    const b = openDb(path.join(newer, 'data', 'asmin.db'));
    b.prepare('INSERT INTO users (email, name, password_hash, role, created_at) VALUES (?,?,?,?,?)').run('fresh@x.io', 'F', 'x', 'admin', 2);
    b.close();
    fs.utimesSync(path.join(older, 'data', 'asmin.db'), new Date(1000), new Date(1000)); // older file
    const target = path.join(root, 'home', 'asmin-data', 'asmin.db');
    const r = rescueDatabase({ target, appRoot: cur, log: () => {} });
    assert.equal(r.action, 'recovered');
    assert.equal(r.from, path.join(older, 'data', 'asmin.db'));
    // NEGATIVE: with no real work anywhere, the newest one wins.
    const t2 = path.join(root, 'home2', 'asmin-data', 'asmin.db');
    fs.rmSync(path.join(older, 'data'), { recursive: true });
    assert.equal(rescueDatabase({ target: t2, appRoot: cur, log: () => {} }).from, path.join(newer, 'data', 'asmin.db'));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('inspectDatabase counts expenses as real work (and an empty file as none)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opsly-insp-'));
  const file = path.join(dir, 'a.db');
  const db = openDb(file);
  db.prepare('INSERT INTO cash_funds (name, created_at) VALUES (?, ?)').run('Main', 1);
  db.prepare("INSERT INTO expenses (fund_id, kind, date, details, amount, created_at, updated_at) VALUES (1, 'expense', '2026-01-01', 'Tea', 500, 1, 1)").run();
  db.close();
  const info = inspectDatabase(file);
  assert.equal(info.expenses, 1);
  assert.equal(info.tasks, 0);
  fs.rmSync(info.dir, { recursive: true, force: true });
  const empty = openDb(path.join(dir, 'b.db')); empty.close();
  const none = inspectDatabase(path.join(dir, 'b.db'));
  assert.equal(none.expenses, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});
