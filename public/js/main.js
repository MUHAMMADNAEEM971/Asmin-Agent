// Boot + hash router.
import { h, icon } from './dom.js';
import { get, post, setCsrf } from './api.js';
import { state, setUsers, setOptions, on, emit, isAdmin, isManager } from './state.js';
import { toast, toastError } from './ui.js';
import { buildShell, NAV, canSeeExpenses } from './shell.js';
import { openEditor, closeEditor, editorIsDirty, editorIsOpen } from './editor.js';
import { renderLogin, renderSetup, renderForced2fa, renderReset, renderForgot } from './views/auth.js';
import home from './views/home.js';
import tasks from './views/tasks.js';
import board from './views/board.js';
import calendar from './views/calendar.js';
import templates from './views/templates.js';
import trash from './views/trash.js';
import audit from './views/audit.js';
import users from './views/users.js';
import settings from './views/settings.js';
import importView from './views/import.js';
import reports from './views/reports.js';
import expenses from './views/expenses.js';
import employees from './views/employees.js';
import assets from './views/assets.js';
import dashboard from './views/dashboard.js';
import security from './views/security.js';
import office from './views/office.js';
import { watchForUpdates, reloadIfReady } from './appUpdates.js';
import './install.js';

const ROUTES = { '/home': home, '/tasks': tasks, '/board': board, '/calendar': calendar, '/templates': templates, '/trash': trash, '/audit': audit, '/users': users, '/settings': settings, '/import': importView, '/reports': reports, '/expenses': expenses, '/employees': employees, '/assets': assets, '/dashboard': dashboard, '/security': security, '/office': office };
const ADMIN_ONLY = new Set(NAV.filter((n) => n.admin).map((n) => n.path));
const MANAGER_ONLY = new Set(NAV.filter((n) => n.manager).map((n) => n.path));
const root = document.getElementById('app');

let shell = null;
let currentPath = null;
let viewCleanups = [];
let pendingDefaults = {};
let lastHash = '';
let currentIds = '';
let ignoreHash = false;

function parseHash() {
  const raw = location.hash.replace(/^#/, '') || '/home';
  const [path, qs = ''] = raw.split('?');
  return { path: ROUTES[path] ? path : '/home', query: Object.fromEntries(new URLSearchParams(qs)) };
}

export function navigate(path, query = {}, { replace = false } = {}) {
  const qs = new URLSearchParams(query).toString();
  const hash = `#${path}${qs ? `?${qs}` : ''}`;
  if (replace) { history.replaceState(null, '', hash); route(); }
  else if (location.hash === hash) route();
  else location.hash = hash;
}

const keep = () => (currentIds ? { ids: currentIds } : {});
const ctx = {
  query: {},
  navigate: (path) => navigate(path),
  openTask: (id) => navigate(currentPath, { ...keep(), task: id }),
  newTask: (defaults = {}) => { pendingDefaults = defaults; navigate(currentPath, { ...keep(), task: 'new' }); },
  onTasksChanged: (fn) => { viewCleanups.push(on('tasks-changed', () => fn().catch(() => {}))); },
};

async function renderView(path) {
  viewCleanups.forEach((f) => f());
  viewCleanups = [];
  currentPath = path;
  const view = ROUTES[path];
  shell.setActive(path, view.title);
  document.title = `${view.title} · Opsly`;
  const el = h('div', { 'data-view': path.slice(1) });
  shell.content.replaceChildren(el);
  window.scrollTo(0, 0);
  if ((ADMIN_ONLY.has(path) && !isAdmin()) || (MANAGER_ONLY.has(path) && !isManager())) {
    el.append(h('div', { class: 'card empty' }, h('div', { class: 'art' }, icon('lock')), h('h3', {}, ADMIN_ONLY.has(path) ? 'Admins only' : 'Managers and admins only'),
      h('p', {}, 'You do not have permission to view this page.'), h('a', { class: 'btn btn-primary', href: '#/home' }, 'Go home')));
    return;
  }
  if (path === '/expenses' && !canSeeExpenses()) {
    el.append(h('div', { class: 'card empty' }, h('div', { class: 'art' }, icon('lock')), h('h3', {}, 'No access to Expenses'),
      h('p', {}, 'Ask your admin to give you access on the People page.'), h('a', { class: 'btn btn-primary', href: '#/home' }, 'Go home')));
    return;
  }
  try {
    await view.render(el, ctx);
  } catch (err) {
    if (err.status === 401) return;
    el.replaceChildren(h('div', { class: 'card empty', role: 'alert' }, h('div', { class: 'art' }, icon('alert')),
      h('h3', {}, "Couldn't load this page"), h('p', {}, err.message),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: () => renderView(path) }, 'Try again')));
  }
}

async function route() {
  if (!shell) return;
  if (ignoreHash) { ignoreHash = false; return; }
  const { path, query } = parseHash();
  if (!query.task && editorIsOpen()) {
    const ok = await closeEditor();
    if (!ok) { ignoreHash = true; location.hash = lastHash; return; }
  }
  if (path !== currentPath || (!query.task && (query.ids ?? '') !== currentIds)) {
    if (query.task && editorIsDirty()) { ignoreHash = true; location.hash = lastHash; return; }
    currentIds = query.ids ?? '';
    ctx.query = query;
    await renderView(path);
  }
  if (query.task) {
    const defaults = pendingDefaults;
    pendingDefaults = {};
    openEditor(query.task, {
      defaults,
      onNavigate: (id, opts = {}) => navigate(currentPath, id ? { ...keep(), task: id } : keep(), opts),
    });
  }
  lastHash = location.hash;
}

let updatesWatched = false;
async function startApp({ user, csrf }) {
  if (!updatesWatched) { updatesWatched = true; watchForUpdates({ busy: editorIsDirty }).catch(() => {}); }
  setCsrf(csrf);
  state.me = user;
  if (user.mustSetup2fa) { showForced2fa(user); return; }
  const [users, options] = await Promise.all([get('/users'), get('/options')]);
  setUsers(users);
  setOptions(options);
  shell?.destroy();
  shell = buildShell({ navigate, newTask: ctx.newTask, openTask: ctx.openTask });
  root.replaceChildren(shell.root);
  currentPath = null;
  // A CEO (view only) starts on the Dashboard: the whole company at a glance.
  if (user.readOnly && (!location.hash || location.hash === '#/home' || location.hash === '#/')) location.replace('#/dashboard');
  await route();
}

function showForced2fa(user) {
  shell?.destroy();
  shell = null;
  currentPath = null;
  document.title = 'Two-step sign-in · Opsly';
  renderForced2fa(root, {
    user,
    onDone: async () => { try { await startApp(await get('/auth/me')); toast('Two-step sign-in is on.', { type: 'success' }); } catch (e) { toastError(e); } },
    onSignOut: () => emit('sign-out'),
  });
}

// An admin may switch on "required" while someone is signed in: the server then refuses
// other requests with setup2fa, and the person is taken to the setup page.
on('setup-2fa', async () => {
  if (!shell) return;
  try { const me = await get('/auth/me'); if (me.user.mustSetup2fa) showForced2fa(me.user); } catch { /* handled elsewhere */ }
});

function showLogin() {
  closeEditor({ force: true }); // keeps the local draft; it is offered again after sign-in
  shell?.destroy();
  shell = null;
  currentPath = null;
  document.querySelectorAll('.drawer, .overlay, .modal, .sheet').forEach((e) => e.remove());
  document.body.style.overflow = '';
  document.title = 'Sign in · Opsly';
  renderLogin(root, { onSuccess: (res) => startApp(res).catch(toastError) });
}

on('session-expired', () => {
  if (!shell || state.factoryReset) return; // the setup code is on screen; "Go to setup" reloads
  toast('Your session has ended. Please sign in again. Unsaved task edits are kept on this device.', { type: 'error', duration: 9000 });
  showLogin();
});

on('sign-out', async () => {
  if (editorIsDirty()) { const ok = await closeEditor(); if (!ok) return; }
  try { await post('/auth/logout'); } catch { /* sign out locally anyway */ }
  setCsrf(null);
  state.me = null;
  showLogin();
  toast('You have been signed out.');
});

window.addEventListener('hashchange', () => {
  if (reloadIfReady()) return;
  const m = location.hash.match(/^#\/reset\?(?:.*&)?token=([A-Za-z0-9_-]{20,100})/);
  if (m) { shell?.destroy(); shell = null; currentPath = null; showReset(m[1]); return; }
  route().catch(toastError);
});
window.addEventListener('beforeunload', (e) => {
  if (editorIsDirty()) { e.preventDefault(); e.returnValue = ''; }
});

/** The emailed reset link opens #/reset?token=…; it works whether or not someone is signed in here. */
function showReset(token) {
  document.title = 'Reset password · Opsly';
  const onSuccess = (res) => startApp(res).catch(toastError);
  renderReset(root, {
    token,
    onDone: ({ message, email, forgot } = {}) => {
      history.replaceState(null, '', `${location.pathname}#/home`); // the used token leaves the address bar
      setCsrf(null);
      state.me = null;
      if (forgot) renderForgot(root, { onSuccess });
      else renderLogin(root, { onSuccess, notice: message, email });
    },
  });
}

async function boot() {
  const resetMatch = location.hash.match(/^#\/reset\?(?:.*&)?token=([A-Za-z0-9_-]{20,100})/);
  if (resetMatch) { showReset(resetMatch[1]); return; }
  try {
    const { needsSetup, needsCode } = await get('/setup/status');
    if (needsSetup) {
      document.title = 'Set up · Opsly';
      renderSetup(root, { needsCode, onSuccess: (res) => startApp(res).catch(toastError) });
      return;
    }
    try {
      const me = await get('/auth/me', { quiet401: true });
      await startApp(me);
    } catch (err) {
      if (err.status === 401) showLogin();
      else throw err;
    }
  } catch (err) {
    root.replaceChildren(h('div', { class: 'auth-main', style: 'min-height:100dvh' }, h('div', { class: 'card empty', role: 'alert' },
      h('div', { class: 'art' }, icon('wifiOff')), h('h3', {}, "Can't reach Opsly"), h('p', {}, err.message),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: () => location.reload() }, 'Try again'))));
  }
}

boot();
