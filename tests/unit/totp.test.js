import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  base32Encode, base32Decode, hotp, totp, verifyTotp, stepAt, newSecret,
  newBackupCodes, hashBackupCode, otpauthUrl, qrDataUrl,
} from '../../server/totp.js';

const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));

test('base32 round-trips and rejects bad characters', () => {
  assert.equal(RFC_SECRET, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.equal(base32Decode(RFC_SECRET).toString(), '12345678901234567890');
  assert.equal(base32Decode('gezd gnbv-gy3t').length, 7); // spaces, dashes, lower case are fine
  assert.throws(() => base32Decode('ABC1'), /Invalid base32/);
});

test('matches the RFC 6238 test vectors (SHA-1)', () => {
  for (const [t, code] of [[59, '94287082'], [1111111109, '07081804'], [1234567890, '89005924'], [2000000000, '69279037']]) {
    assert.equal(hotp(RFC_SECRET, Math.floor(t / 30), 8), code);
  }
  assert.equal(hotp(RFC_SECRET, 0), '755224'); // RFC 4226 appendix D
});

test('accepts the current code and one step of drift, refuses older codes and replays', () => {
  const s = newSecret();
  const ms = 1_700_000_000_000;
  assert.equal(verifyTotp(s, totp(s, ms), { ms }), stepAt(ms));
  assert.equal(verifyTotp(s, totp(s, ms - 30_000), { ms }), stepAt(ms) - 1);
  assert.equal(verifyTotp(s, totp(s, ms + 30_000), { ms }), stepAt(ms) + 1);
  assert.equal(verifyTotp(s, totp(s, ms - 90_000), { ms }), null);
  assert.equal(verifyTotp(s, totp(s, ms), { ms, lastStep: stepAt(ms) }), null, 'a used code cannot be used again');
  for (const bad of ['', '12345', '1234567', 'abcdef', null, undefined]) assert.equal(verifyTotp(s, bad, { ms }), null);
});

test('backup codes are unique, readable and hashed ignoring case and dashes', () => {
  const codes = newBackupCodes();
  assert.equal(codes.length, 10);
  assert.equal(new Set(codes).size, 10);
  for (const c of codes) assert.match(c, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.equal(hashBackupCode(codes[0]), hashBackupCode(codes[0].toLowerCase().replace('-', ' ')));
  assert.notEqual(hashBackupCode(codes[0]), hashBackupCode(codes[1]));
});

test('otpauth link and QR image', () => {
  const url = otpauthUrl({ secret: 'ABCD', email: 'a+b@x.io' });
  assert.match(url, /^otpauth:\/\/totp\/Opsly%3Aa%2Bb%40x\.io\?secret=ABCD&issuer=Opsly/);
  const qr = qrDataUrl(url);
  assert.match(qr, /^data:image\/svg\+xml;base64,/);
  assert.match(Buffer.from(qr.split(',')[1], 'base64').toString(), /^<svg/);
});

test('the QR code is small and crisp enough for a phone to read off a screen', () => {
  // A long email and a 32-character key: still at most 37×37 squares (it was 49×49).
  const url = otpauthUrl({ secret: 'A'.repeat(32), email: 'firstname.lastname1234@companyname.com' });
  assert.doesNotMatch(url, /algorithm|digits|period/, 'defaults are left out to keep the code small');
  const svg = Buffer.from(qrDataUrl(url).split(',')[1], 'base64').toString();
  assert.match(svg, /shape-rendering="crispEdges"/);
  const size = Number(/viewBox="0 0 (\d+)/.exec(svg)[1]);
  const modules = size / 8 - 8; // 8 px squares, 4-square quiet zone on each side
  assert.ok(modules <= 41, `${modules} squares`);
});

test('NEGATIVE: a link with no key or email still makes a valid image; an empty text is refused', () => {
  assert.match(qrDataUrl(otpauthUrl({ secret: '', email: '' })), /^data:image\/svg\+xml;base64,/);
  assert.throws(() => qrDataUrl(''.padEnd(5000, 'x')));
});
