// Time-based one-time passwords (RFC 6238), the 6-digit codes from Google Authenticator,
// Microsoft Authenticator, 1Password, Authy and others. Built on Node's crypto only.
import crypto from 'node:crypto';
import qrcode from 'qrcode-generator';
import { sha256 } from './security.js';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const STEP_SECONDS = 30;
export const DIGITS = 6;

export function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str) {
  const clean = String(str).toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('Invalid base32 secret.');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

export const newSecret = () => base32Encode(crypto.randomBytes(20)); // 160 bits, as RFC 4226 recommends

/** HOTP value for a counter (RFC 4226). */
export function hotp(secretB32, counter, digits = DIGITS) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = crypto.createHmac('sha1', base32Decode(secretB32)).update(msg).digest();
  const off = mac[mac.length - 1] & 15;
  const bin = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

export const stepAt = (ms = Date.now()) => Math.floor(ms / 1000 / STEP_SECONDS);
export const totp = (secretB32, ms = Date.now()) => hotp(secretB32, stepAt(ms));

/**
 * Check a code, allowing one step of clock drift either way.
 * Returns the matching time step, or null. Steps at or before `lastStep` are refused,
 * so a code that was already used cannot be replayed.
 */
export function verifyTotp(secretB32, code, { ms = Date.now(), lastStep = 0, window = 1 } = {}) {
  const c = String(code ?? '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const now = stepAt(ms);
  for (let d = -window; d <= window; d += 1) {
    const step = now + d;
    if (step <= lastStep) continue;
    const expected = hotp(secretB32, step);
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(c))) return step;
  }
  return null;
}

/** Ten one-time backup codes like "7KQ4-M2XD". Only their hashes are stored. */
export function newBackupCodes(n = 10) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I
  return Array.from({ length: n }, () => {
    const bytes = crypto.randomBytes(8);
    const s = [...bytes].map((b) => alphabet[b % alphabet.length]).join('');
    return `${s.slice(0, 4)}-${s.slice(4)}`;
  });
}
export const normalizeBackupCode = (c) => String(c ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export const hashBackupCode = (c) => sha256(`opsly-backup:${normalizeBackupCode(c)}`);

export function otpauthUrl({ secret, email, issuer = 'Opsly' }) {
  const label = encodeURIComponent(`${issuer}:${email}`);
  // SHA1, 6 digits and 30 seconds are what every authenticator app assumes, so they are left out:
  // a shorter link makes a QR code with fewer, bigger squares that a phone reads off a screen easily.
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}`;
}

/** QR code as an SVG data URL (allowed by the page's img-src 'self' data: policy). */
export function qrDataUrl(text) {
  // Low error correction is right for a clean screen and keeps the code small (about 37×37 squares).
  const qr = qrcode(0, 'L');
  qr.addData(text);
  qr.make();
  const svg = qr.createSvgTag({ cellSize: 8, margin: 4, scalable: true }).replace('<svg ', '<svg shape-rendering="crispEdges" ');
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}
