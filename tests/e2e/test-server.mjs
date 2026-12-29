// Starts a fresh server with an empty database for each test run.
// Every write to tasks is logged to test-data/writes.log to debug failures.
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createApp } from '../../server/app.js';

const dir = path.resolve('test-data');
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });
const log = fs.createWriteStream(path.join(dir, 'writes.log'));
// Emails are kept in memory instead of being sent; tests read them from /__test/mail?to=…
const sent = [];
const mailer = { from: 'Opsly <test@opsly.test>', send: async (m) => { sent.push({ ...m, at: Date.now() }); } };
const { app } = createApp({ dbPath: path.join(dir, 'e2e.db'), loginRateLimit: 100000, resetRateLimit: 100000, requestRateLimit: 100000, mailer });
const outer = express();
outer.disable('x-powered-by');
outer.use((req, res, next) => {
  if (req.method !== 'GET' && req.url.startsWith('/api/tasks')) {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => log.write(`${new Date().toISOString()} ${req.method} ${req.url} ${req.headers['user-agent']?.slice(-30)} ${body}\n`));
  }
  next();
});
outer.get('/__test/mail', (req, res) => res.json(sent.filter((m) => m.to === req.query.to)));
outer.use(app);
outer.listen(4173, '127.0.0.1', () => console.log('test server on 4173'));
