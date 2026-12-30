import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { chooseDbPath } from './db.js';
import { mailerFromEnv } from './mailer.js';
import { recordBoot } from './routes/system.js';

const appRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// PORT can be a number or, on some hosts (Passenger/LiteSpeed), a socket path.
const rawPort = process.env.PORT;
const port = !rawPort ? 3000 : /^\d+$/.test(rawPort) ? Number(rawPort) : rawPort;
// Locally we listen on 127.0.0.1 only. When a host gives us PORT, its proxy must reach us.
const host = process.env.HOST || (rawPort ? '0.0.0.0' : '127.0.0.1');
const { dbPath, persistent, note } = chooseDbPath({ appRoot });
console.log(`Opsly database: ${dbPath || '(default in the data folder)'} (${note})`);
if (!persistent && process.env.PORT) {
  console.warn('WARNING: the database is inside the app folder. A redeploy can replace this folder and lose all data. Set DB_PATH=~/asmin-data/asmin.db');
}
const mailer = mailerFromEnv();
console.log(mailer ? `Password reset email: on (sending as ${mailer.from})` : 'Password reset email: off (set SMTP_HOST, SMTP_USER, SMTP_PASS to turn it on)');
const { app, db } = createApp({
  mailer,
  dbPath,
  loginRateLimit: Number(process.env.LOGIN_RATE_LIMIT) || 20,
  secureCookies: process.env.COOKIE_SECURE === '1',
  storageAtRisk: !persistent && Boolean(process.env.PORT),
  storageInfo: { persistent },
});
const starts = recordBoot(db);
console.log(`Opsly data: start number ${starts} for this database${starts === 1 ? ' (new or replaced database)' : ''}`);

const onListen = () => console.log(`Opsly running on ${typeof port === 'number' ? `http://${host}:${port}` : port}`);
const server = typeof port === 'number' ? app.listen(port, host, onListen) : app.listen(port, onListen);

// Graceful shutdown: finish requests, then checkpoint and close the database.
function shutdown(signal) {
  console.log(`${signal} received, shutting down...`);
  server.close(() => {
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.close(); } catch { /* already closed */ }
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
