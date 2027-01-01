// App layout: sidebar (laptop), bottom nav + FAB (mobile), quick add, theme, shortcuts.
import { h, icon, avatar, PRIORITY_LABEL, CATEGORY_LABEL, RECURRENCE_LABEL, dueInfo, fmtTime } from './dom.js';
import { notificationBell } from './notifications.js';
import { post } from './api.js';
import { state, emit, isAdmin, isManager, isViewOnly, roleName } from './state.js';
import { parseQuickAdd } from './quickadd.js';
import { toast, toastError, modal, sheet } from './ui.js';

export const NAV = [
  { path: '/home', label: 'Home', icon: 'home' },
  { path: '/tasks', label: 'All tasks', short: 'Tasks', icon: 'list' },
  { path: '/board', label: 'Board', icon: 'board' },
  { path: '/calendar', label: 'Calendar', icon: 'calendar' },
  { path: '/templates', label: 'Templates', icon: 'template' },
  { path: '/import', label: 'Import & export', icon: 'upload' },
  { path: '/expenses', label: 'Expenses', icon: 'wallet', expenses: true }, // shown to anyone with view or edit access
  { path: '/reports', label: 'Reports', icon: 'chart', manager: true },
  { section: 'Office' },
  { path: '/dashboard', label: 'Dashboard', icon: 'gauge', manager: true },
  { path: '/employees', label: 'Employees', icon: 'idcard', manager: true },
  { path: '/assets', label: 'Assets', icon: 'laptop', manager: true },
  { path: '/office', label: 'Office tools', short: 'Office', icon: 'building' },
  { section: 'Admin' },
  { path: '/trash', label: 'Trash', icon: 'trash' },
  { path: '/users', label: 'People', icon: 'users', admin: true },
  { path: '/security', label: 'Security', icon: 'lock', admin: true },
  { path: '/audit', label: 'Audit log', icon: 'shield', admin: true },
  { path: '/settings', label: 'Settings', icon: 'settings' },
];

export const canSeeExpenses = () => ['view', 'edit'].includes(state.me?.expenseAccess);
export const canEditExpenses = () => state.me?.expenseAccess === 'edit';

// ---------- theme ----------
export const currentThemePref = () => localStorage.getItem('opsly:theme') || 'system';
export function applyTheme(pref) {
  localStorage.setItem('opsly:theme', pref);
  const dark = pref === 'dark' || (pref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0e1020' : '#2432dd');
}
function toggleTheme() {
  applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
}

export function signOut() { emit('sign-out'); }

export function showShortcuts() {
  const row = (keys, text) => h('div', { style: 'display:flex;justify-content:space-between;gap:12px;align-items:center' }, h('span', {}, text), h('span', {}, keys.map((k) => h('span', { class: 'kbd', style: 'margin-left:4px' }, k))));
  modal({
    title: 'Keyboard shortcuts', label: 'shortcuts',
    body: [
      row(['N'], 'New task (quick add)'), row(['/'], 'Search tasks'), row(['G', 'H'], 'Go to Home'), row(['G', 'T'], 'Go to All tasks'),
      row(['G', 'B'], 'Go to Board'), row(['G', 'C'], 'Go to Calendar'), row(['Ctrl', 'S'], 'Save the open task'), row(['Esc'], 'Close panel'), row(['?'], 'Show this help'),
      h('hr', { style: 'border:0;border-top:1px solid var(--border);margin:4px 0' }),
      h('b', {}, 'Quick add tips'),
      h('div', { class: 'small muted' }, 'Type "Pay internet bill friday at 3pm !high #finance @sara every month". Opsly picks up the date, time, priority (!low !medium !high !urgent), category or label (#), person (@) and repeat (every day, every weekday, every 2 weeks, monthly, quarterly, yearly).'),
    ],
  });
}

// ---------- quick add ----------
function quickAddUsers() {
  return state.users.filter((u) => u.active).map((u) => ({ ...u, isMe: u.id === state.me.id }));
}

function previewChips(p) {
  const chips = [];
  const d = p.due_date && dueInfo(p.due_date, 'todo');
  if (d) chips.push(h('span', { class: 'chip chip-brand' }, icon('calendar'), d.text.replace(' · overdue', ''), p.due_time ? ` · ${fmtTime(p.due_time)}` : ''));
  if (p.priority) chips.push(h('span', { class: `chip ${['high', 'urgent'].includes(p.priority) ? 'chip-accent' : 'chip-brand'}` }, icon('flag'), PRIORITY_LABEL[p.priority]));
  if (p.category) chips.push(h('span', { class: 'chip chip-brand' }, CATEGORY_LABEL[p.category]));
  p.labels.forEach((l) => chips.push(h('span', { class: 'chip chip-brand' }, `#${l}`)));
  if (p.assignee_id) chips.push(h('span', { class: 'chip chip-brand' }, icon('user'), state.usersById[p.assignee_id]?.name));
  if (p.recurrence) chips.push(h('span', { class: 'chip chip-brand' }, icon('repeat'), RECURRENCE_LABEL[p.recurrence]));
  return chips;
}

function toPayload(p) {
  const out = { title: p.title };
  for (const k of ['due_date', 'due_time', 'priority', 'category', 'assignee_id', 'recurrence']) if (p[k]) out[k] = p[k];
  if (p.labels.length) out.labels = p.labels;
  return out;
}

/** Quick-add input. onMore(defaults) opens the full editor. */
export function quickAdd({ onMore, onCreated, inSheet = false }) {
  const preview = h('div', { class: 'qa-preview', 'aria-live': 'polite', 'data-testid': 'qa-preview' });
  const tips = h('div', { class: 'qa-pop small', hidden: true },
    h('b', {}, 'Tip: '), 'type naturally, e.g. ', h('i', {}, '"Renew domain friday !high #it @me"'), '. Press ', h('span', { class: 'kbd' }, 'Enter'), ' to add.',
    h('div', { style: 'margin-top:6px' }, preview));
  const input = h('input', {
    class: 'input', type: 'text', name: 'quickadd', maxlength: 300, autocomplete: 'off', enterkeyhint: 'done',
    placeholder: inSheet ? 'What needs to be done?' : 'Add a task…  e.g. "Pay internet bill friday !high"',
    'aria-label': 'Quick add task', 'data-testid': 'quickadd-input',
    oninput: () => update(),
    onfocus: () => { if (!inSheet) tips.hidden = false; },
    onblur: () => setTimeout(() => { if (!inSheet) tips.hidden = true; }, 150),
    onkeydown: (e) => {
      if (e.key === 'Enter') { e.preventDefault(); submit(); }
      if (e.key === 'Escape') { input.value = ''; update(); input.blur(); }
    },
  });
  const sheetPreview = h('div', { class: 'qa-preview', 'aria-live': 'polite' });
  function parsed() {
    return parseQuickAdd(input.value, { today: new Date(), users: quickAddUsers(), categories: state.options.category.filter((c) => !c.archived).map((c) => c.value) });
  }
  function update() {
    const chips = previewChips(parsed());
    preview.replaceChildren(...chips);
    sheetPreview.replaceChildren(...previewChips(parsed()));
  }
  let busy = false;
  async function submit() {
    if (busy) return;
    const p = parsed();
    if (!p.title) { toast('Type what needs to be done first.', { type: 'error' }); input.focus(); return; }
    busy = true;
    try {
      const task = await post('/tasks', toPayload(p));
      input.value = ''; update();
      emit('tasks-changed');
      toast(`Added "${task.title}"`, { type: 'success', action: { label: 'Open', fn: () => onMore(null, task.id) } });
      onCreated?.(task);
    } catch (err) { toastError(err); } finally { busy = false; }
  }
  const more = () => { const p = parsed(); onMore(toPayload(p)); input.value = ''; update(); };
  if (inSheet) {
    return {
      input,
      el: h('div', { style: 'display:grid;gap:12px' },
        h('h2', {}, 'New task'), input, sheetPreview,
        h('div', { class: 'small muted' }, 'Tip: add "tomorrow", "!high", "#it" or "@name" and Opsly fills it in.'),
        h('div', { style: 'display:flex;gap:8px' },
          h('button', { class: 'btn btn-outline', type: 'button', style: 'flex:1', onclick: more }, 'More options'),
          h('button', { class: 'btn btn-primary', type: 'button', style: 'flex:1', 'data-testid': 'quickadd-submit', onclick: submit }, icon('plus'), 'Add task'))),
    };
  }
  return { input, el: h('div', { class: 'quickadd' }, icon('plus'), input, tips) };
}

// ---------- shell ----------
export function buildShell({ navigate, newTask, openTask }) {
  const visible = NAV.filter((n) => (!n.admin || isAdmin()) && (!n.manager || isManager()) && (!n.expenses || canSeeExpenses()));
  const links = new Map();
  const navLink = (n, cls = 'nav-link') => {
    const a = h('a', { class: cls, href: `#${n.path}`, 'data-path': n.path }, icon(n.icon), h('span', {}, n.label));
    (links.get(n.path) || links.set(n.path, []).get(n.path)).push(a);
    return a;
  };
  const sidebar = h('nav', { class: 'sidebar', 'aria-label': 'Main' },
    h('a', { class: 'brand', href: '#/home' }, h('span', { class: 'brand-mark' }, icon('check')), 'Opsly'),
    visible.map((n) => (n.section ? h('div', { class: 'nav-section' }, n.section) : navLink(n))),
    h('div', { class: 'sidebar-footer' }, avatar(state.me),
      h('div', { class: 'who' }, h('div', { class: 'small' }, h('b', {}, state.me.name)), h('div', { class: 'small muted' }, roleName(state.me))),
      h('button', { class: 'btn btn-ghost btn-icon btn-sm', type: 'button', 'aria-label': 'Sign out', title: 'Sign out', onclick: signOut }, icon('logout'))));

  const qa = quickAdd({ onMore: (defaults, id) => (id ? openTask(id) : newTask(defaults)) });
  const pageTitle = h('div', { class: 'page-title' });
  const topbar = h('header', { class: 'topbar' },
    h('a', { class: 'brand mobile-brand', href: '#/home', style: 'padding:0' }, h('span', { class: 'brand-mark' }, icon('check')), 'Opsly'),
    pageTitle,
    qa.el,
    h('div', { style: 'display:flex;gap:4px;margin-left:auto' },
      notificationBell({ openTask }),
      h('button', { class: 'btn btn-ghost btn-icon', type: 'button', 'aria-label': 'Open search', title: 'Search (/)', onclick: () => focusSearch(navigate) }, icon('search')),
      h('button', { class: 'btn btn-ghost btn-icon', type: 'button', 'aria-label': 'Toggle dark mode', title: 'Toggle dark mode', onclick: toggleTheme }, icon('moon')),
      h('button', { class: 'btn btn-ghost btn-icon', type: 'button', 'aria-label': 'Keyboard shortcuts and help', title: 'Help (?)', onclick: showShortcuts }, icon('keyboard'))));

  const offline = h('div', { class: 'offline-banner', role: 'status', hidden: navigator.onLine }, "You're offline. Anything you type in a task is kept on this device.");
  window.addEventListener('online', () => { offline.hidden = true; toast('Back online', { type: 'success' }); });
  window.addEventListener('offline', () => { offline.hidden = false; });

  const content = h('main', { class: 'content', id: 'main', tabindex: '-1' });
  const moreBtn = h('button', { type: 'button', 'aria-label': 'More pages', onclick: () => openMoreSheet() }, icon('menu'), 'More');
  const bottom = h('nav', { class: 'bottomnav', 'aria-label': 'Main mobile' },
    NAV.slice(0, 4).map((n) => {
      const a = h('a', { href: `#${n.path}`, 'data-path': n.path }, icon(n.icon), n.short || n.label);
      (links.get(n.path) || links.set(n.path, []).get(n.path)).push(a);
      return a;
    }), moreBtn);
  const fab = h('button', { class: 'fab', type: 'button', 'aria-label': 'Add task', 'data-testid': 'fab', onclick: () => openQuickSheet() }, icon('plus'));

  function openMoreSheet() {
    const s = sheet(h('div', { class: 'sheet-menu' },
      h('div', { style: 'display:flex;gap:10px;align-items:center;padding:4px 12px 10px' }, avatar(state.me),
        h('div', {}, h('b', {}, state.me.name), h('div', { class: 'small muted' }, state.me.email))),
      visible.slice(4).filter((n) => !n.section).map((n) => h('a', { class: 'nav-link', href: `#${n.path}`, onclick: () => s.close() }, icon(n.icon), n.label)),
      h('button', { class: 'nav-link', type: 'button', style: 'border:0;background:none;width:100%;cursor:pointer', onclick: () => { s.close(); signOut(); } }, icon('logout'), 'Sign out')), { label: 'More pages' });
    s.el.querySelector('a')?.focus();
  }
  function openQuickSheet() {
    let s;
    const q = quickAdd({ inSheet: true, onMore: (d, id) => { s.close(); if (id) openTask(id); else newTask(d); }, onCreated: () => s.close() });
    s = sheet(q.el, { label: 'New task' });
    setTimeout(() => q.input.focus(), 50);
  }

  // Admin-only: the database is inside the app folder, so the next update could wipe it.
  const storage = state.me.storageAtRisk ? h('div', { class: 'storage-banner', role: 'alert', 'data-testid': 'storage-warning' },
    'Data is stored inside the app folder, so the next update can erase it. In your host, set DB_PATH=~/asmin-data/asmin.db and redeploy.') : null;
  // CEO (view only): no quick add or add button, and a clear note at the top. The server refuses changes anyway.
  const viewOnly = isViewOnly();
  document.body.classList.toggle('view-only', viewOnly);
  if (viewOnly) qa.el.remove();
  const viewBanner = viewOnly ? h('div', { class: 'view-only-banner', role: 'note', 'data-testid': 'view-only-banner' }, icon('eye'),
    h('span', {}, h('b', {}, 'View only. '), 'You can see everything but not change it.')) : null;
  const root = h('div', { class: 'shell' }, sidebar, h('div', { class: 'main' }, storage, viewBanner, offline, topbar, content), bottom, viewOnly ? null : fab);

  // keyboard shortcuts
  let gPressed = 0;
  const onKey = (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
    if (typing || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('.modal, .drawer, .sheet')) return;
    const k = e.key.toLowerCase();
    if (Date.now() - gPressed < 1000) {
      const map = { h: '/home', t: '/tasks', b: '/board', c: '/calendar' };
      gPressed = 0;
      if (map[k]) { e.preventDefault(); navigate(map[k]); }
      return;
    }
    if (k === 'g') gPressed = Date.now();
    else if (k === 'n') { e.preventDefault(); if (window.matchMedia('(max-width: 900px)').matches) openQuickSheet(); else qa.input.focus(); }
    else if (k === '/') { e.preventDefault(); focusSearch(navigate); }
    else if (e.key === '?') { e.preventDefault(); showShortcuts(); }
  };
  document.addEventListener('keydown', onKey);

  return {
    root, content,
    setActive(path, title) {
      pageTitle.textContent = title;
      for (const [p, els] of links) els.forEach((a) => (p === path ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
      if (NAV.slice(0, 4).some((n) => n.path === path)) moreBtn.removeAttribute('aria-current');
      else moreBtn.setAttribute('aria-current', 'page');
    },
    destroy() { document.removeEventListener('keydown', onKey); },
  };
}

function focusSearch(navigate) {
  if (!location.hash.startsWith('#/tasks')) navigate('/tasks');
  const tryFocus = (n) => { const s = document.getElementById('task-search'); if (s) s.focus(); else if (n) setTimeout(() => tryFocus(n - 1), 60); };
  tryFocus(20);
}

