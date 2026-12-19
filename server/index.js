import { createApp } from './app.js';

const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || '127.0.0.1';
const { app, db } = createApp({
  dbPath: process.env.DB_PATH || undefined,
  loginRateLimit: Number(process.env.LOGIN_RATE_LIMIT) || 20,
  secureCookies: process.env.COOKIE_SECURE === '1',
});

const server = app.listen(port, host, () => {
  console.log(`Asmin running at http://${host}:${port}`);
});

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
