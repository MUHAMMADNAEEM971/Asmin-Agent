// Shared app state + a tiny event bus.
export const state = {
  me: null,
  users: [],
  usersById: {},
};

const listeners = {};
export function on(evt, fn) {
  (listeners[evt] ||= new Set()).add(fn);
  return () => listeners[evt].delete(fn);
}
export function emit(evt, payload) {
  for (const fn of listeners[evt] || []) fn(payload);
}

export function setUsers(list) {
  state.users = list;
  state.usersById = Object.fromEntries(list.map((u) => [u.id, u]));
}

export const isAdmin = () => state.me?.role === 'admin';
export const isManager = () => ['admin', 'manager'].includes(state.me?.role);

// Per-user local storage (drafts, filters, preferences).
const key = (k) => `asmin:${state.me?.id ?? 'anon'}:${k}`;
export const store = {
  get(k, fallback = null) {
    try { const v = localStorage.getItem(key(k)); return v === null ? fallback : JSON.parse(v); } catch { return fallback; }
  },
  set(k, v) { try { localStorage.setItem(key(k), JSON.stringify(v)); } catch { /* storage full or blocked */ } },
  remove(k) { try { localStorage.removeItem(key(k)); } catch { /* ignore */ } },
};
