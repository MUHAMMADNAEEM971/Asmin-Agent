// Shared app state + a tiny event bus.
import { CATEGORY_LABEL } from './dom.js';

export const state = {
  me: null,
  users: [],
  usersById: {},
  options: { category: [], department: [], location: [] },
};

/** Custom dropdown lists from the server. Categories also feed CATEGORY_LABEL used everywhere. */
export function setOptions(opts) {
  state.options = opts;
  for (const c of opts.category) CATEGORY_LABEL[c.value] = c.label;
}
/** Active (not archived) choices for a list, keeping `keep` visible even if archived. */
export const optionChoices = (kind, keep) => state.options[kind].filter((o) => !o.archived || o.value === keep);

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

/** Role as people say it: Super Admin, Admin, Manager or Employee (stored as admin/manager/member). */
export const roleName = (u) => (u?.superAdmin ? 'Super Admin' : { admin: 'Admin', manager: 'Manager', member: 'Employee', viewer: 'CEO (view only)' }[u?.role] ?? '');
export const isAdmin = () => state.me?.role === 'admin';
/** Sees the manager pages (reports, dashboard, employees, assets, office). A CEO (view only) does too. */
export const isManager = () => ['admin', 'manager', 'viewer'].includes(state.me?.role);
/** Can change things a manager can change. A CEO (view only) cannot. */
export const canManage = () => ['admin', 'manager'].includes(state.me?.role);
export const isViewOnly = () => !!state.me?.readOnly;

// Per-user local storage (drafts, filters, preferences).
const key = (k) => `opsly:${state.me?.id ?? 'anon'}:${k}`;
export const store = {
  get(k, fallback = null) {
    try { const v = localStorage.getItem(key(k)); return v === null ? fallback : JSON.parse(v); } catch { return fallback; }
  },
  set(k, v) { try { localStorage.setItem(key(k), JSON.stringify(v)); } catch { /* storage full or blocked */ } },
  remove(k) { try { localStorage.removeItem(key(k)); } catch { /* ignore */ } },
};
