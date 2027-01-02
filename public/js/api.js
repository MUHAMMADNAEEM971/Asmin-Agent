// API client: JSON only, CSRF header, friendly errors, session-expiry event.
import { emit } from './state.js';

let csrf = null;
export const setCsrf = (t) => { csrf = t; };

export class ApiError extends Error {
  constructor(status, message, data = {}) { super(message); this.status = status; this.data = data; }
}

export async function api(path, { method = 'GET', body, quiet401 = false } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (csrf && method !== 'GET') headers['X-CSRF-Token'] = csrf;
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method, headers, credentials: 'same-origin',
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, "Can't reach the server. Check your connection; your changes are kept on this device.");
  }
  let data = {};
  const text = await res.text();
  if (text) { try { data = JSON.parse(text); } catch { data = {}; } }
  if (!res.ok) {
    if (res.status === 401 && !quiet401) emit('session-expired');
    if (res.status === 403 && data.setup2fa) emit('setup-2fa');
    throw new ApiError(res.status, data.error || `Request failed (${res.status}).`, data);
  }
  return data;
}

export const get = (p, o) => api(p, o);
export const post = (p, body = {}) => api(p, { method: 'POST', body });
export const patch = (p, body = {}) => api(p, { method: 'PATCH', body });
export const put = (p, body = {}) => api(p, { method: 'PUT', body });
export const del = (p, body = {}) => api(p, { method: 'DELETE', body });
