// Small input helpers shared by the office modules: trimmed text, money in minor units, dates.
import { HttpError, isValidDate } from './tasks.js';

export const has = (body, k) => Object.prototype.hasOwnProperty.call(body ?? {}, k);
export const text = (v, max) => (v === null || v === undefined ? '' : String(v).replace(/\s+/g, ' ').trim().slice(0, max));
export const longText = (v, max = 4000) => (typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim().slice(0, max) : '');
const MAX_MINOR = 1e11; // Rs 1 billion
/** "12,500.50" → 1250050 (paisa). Empty → null unless required. */
export function money(v, field, { required = false, positive = false } = {}) {
  if (v === null || v === undefined || v === '') {
    if (required) throw new HttpError(400, 'Enter an amount.', { field });
    return null;
  }
  const n = Number(String(v).replace(/[, ]/g, ''));
  if (!Number.isFinite(n) || n < 0 || (positive && n <= 0)) throw new HttpError(400, positive ? 'Enter an amount above zero, like 4500.' : 'Enter an amount like 4500.', { field });
  const minor = Math.round(n * 100);
  if (minor > MAX_MINOR) throw new HttpError(400, 'That amount is too large.', { field });
  return minor;
}
export const fromMinor = (m) => (m === null || m === undefined ? null : m / 100);
export function date(v, field, { required = false } = {}) {
  if (v === null || v === undefined || v === '') {
    if (required) throw new HttpError(400, 'Choose a date.', { field });
    return null;
  }
  if (!isValidDate(v)) throw new HttpError(400, 'Use a date like 2026-03-01.', { field });
  return v;
}
export function oneOf(v, list, field, message) {
  if (!list.includes(v)) throw new HttpError(400, message, { field });
  return v;
}
export function wholeNumber(v, field, { min = 0, max = 1e9, required = true } = {}) {
  if ((v === null || v === undefined || v === '') && !required) return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, `Enter a whole number${min > 0 ? ` of at least ${min}` : ''}.`, { field });
  return n;
}
export const likeArg = (q) => `%${String(q).trim().slice(0, 80).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
