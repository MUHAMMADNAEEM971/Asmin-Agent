// Bell in the top bar: assignments, comments, @mentions, unblocked tasks, plus due-soon and reminders.
// Reminders are worked out here with the device's own clock and time zone.
import { h, icon, timeAgo, dueInfo, fmtTime } from './dom.js';
import { get, post } from './api.js';
import { store } from './state.js';
import { sheet } from './ui.js';

const OFFSET_MIN = { at_due: 0, '1h': 60, '1d': 1440, '2d': 2880, '1w': 10080 };
const KIND_ICON = { assigned: 'user', comment: 'comment', mention: 'comment', unblocked: 'link', report: 'chart', alert_warranty: 'laptop', alert_stock: 'layers', alert_bill: 'wallet', meeting: 'users' };

/** When does this task's reminder fire? (All-day tasks count as due at 9:00.) */
export function reminderAt(task) {
  if (!task.due_date || !task.reminder || task.reminder === 'none') return null;
  const [y, m, d] = task.due_date.split('-').map(Number);
  const [hh, mm] = (task.due_time || '09:00').split(':').map(Number);
  return new Date(y, m - 1, d, hh, mm).getTime() - OFFSET_MIN[task.reminder] * 60000;
}

export function notificationBell({ openTask }) {
  let data = { items: [], unread: 0, upcoming: [] };
  const badge = h('span', { class: 'bell-badge', hidden: true, 'aria-hidden': 'true' });
  const btn = h('button', {
    class: 'btn btn-ghost btn-icon bell', type: 'button', 'aria-label': 'Notifications', 'data-testid': 'bell',
    onclick: () => open(),
  }, icon('bell'), badge);

  const reminderKey = (t) => `${t.id}:${t.due_date}:${t.due_time ?? ''}:${t.reminder}`;
  const activeReminders = () => data.upcoming.filter((t) => { const at = reminderAt(t); return at !== null && Date.now() >= at; });
  const unseen = () => {
    const seen = new Set(store.get('seenReminders', []));
    return activeReminders().filter((t) => !seen.has(reminderKey(t))).length;
  };
  function paint() {
    const n = data.unread + unseen();
    badge.hidden = n === 0;
    badge.textContent = n > 9 ? '9+' : String(n);
    btn.setAttribute('aria-label', n ? `Notifications, ${n} new` : 'Notifications');
  }
  async function refresh() {
    if (!document.contains(btn)) { clearInterval(timer); return; }
    try { data = await get('/notifications', { quiet401: true }); paint(); } catch { /* offline or signed out: try again later */ }
  }
  const timer = setInterval(refresh, 60000);
  setTimeout(refresh, 0);

  function open() {
    const reminders = activeReminders();
    const today = new Date();
    const soon = data.upcoming.filter((t) => !reminders.includes(t)
      && (new Date(`${t.due_date}T00:00:00`) - new Date(today.getFullYear(), today.getMonth(), today.getDate())) / 86400000 <= 1);
    const taskLine = (t, why) => h('button', {
      class: 'notif', type: 'button', onclick: () => { s.close(); openTask(t.id); },
    }, h('span', { class: `notif-icon${dueInfo(t.due_date, t.status)?.overdue ? ' hot' : ''}` }, icon(why === 'reminder' ? 'bell' : 'clock')),
    h('span', { class: 'notif-body' }, h('b', {}, t.title),
      h('span', { class: 'muted small' }, `${dueInfo(t.due_date, t.status)?.text ?? ''}${t.due_time ? ` · ${fmtTime(t.due_time)}` : ''}${why === 'reminder' ? ' · reminder' : ''}`)));
    const content = h('div', { class: 'notif-panel', 'data-testid': 'notif-panel' },
      h('div', { class: 'section-title' }, h('h2', {}, 'Notifications'),
        data.unread ? h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: async () => { await post('/notifications/read', {}); await refresh(); s.close(); open(); } }, 'Mark all read') : null),
      reminders.length || soon.length ? h('div', { class: 'notif-group' }, h('div', { class: 'label' }, 'Due soon'),
        reminders.map((t) => taskLine(t, 'reminder')), soon.map((t) => taskLine(t, 'soon'))) : null,
      h('div', { class: 'notif-group' }, h('div', { class: 'label' }, 'Activity'),
        data.items.length ? data.items.map((n) => h('button', {
          class: `notif${n.read_at ? '' : ' unread'}`, type: 'button',
          onclick: async () => { s.close(); if (!n.read_at) post('/notifications/read', { ids: [n.id] }).then(refresh).catch(() => {}); if (n.task_id) openTask(n.task_id); else if (n.kind === 'access_request') location.hash = '#/users'; else if (n.kind === 'office_request') location.hash = '#/office'; else if (n.kind === 'announcement') location.hash = '#/home'; else if (n.kind === 'meeting') location.hash = '#/meetings'; else if (n.kind === 'report') { store.set('reportsTab', 'auto'); location.hash = '#/reports'; } else if (n.kind === 'alert_warranty') { store.set('assetFilters', { status: '', category: '', warranty: /ends|in \d+ days|need/.test(n.message) ? 'expiring' : 'expired' }); location.hash = '#/assets'; if (location.hash === '#/assets') window.dispatchEvent(new HashChangeEvent('hashchange')); } else if (n.kind === 'alert_stock' || n.kind === 'alert_bill') { store.set('officeTab', n.kind === 'alert_stock' ? 'supplies' : 'bills'); location.hash = '#/office'; if (location.hash === '#/office') window.dispatchEvent(new HashChangeEvent('hashchange')); } },
        }, h('span', { class: 'notif-icon' }, icon(KIND_ICON[n.kind] ?? 'bell')),
        h('span', { class: 'notif-body' }, h('span', {}, n.message), h('span', { class: 'muted small' }, timeAgo(n.created_at)))))
          : h('p', { class: 'muted small' }, 'Nothing yet. You will see it here when someone assigns you a task, comments, or mentions you with @name.')));
    const s = sheet(content, { label: 'Notifications' });
    s.el.classList.add('sheet-notif');
    store.set('seenReminders', [...new Set([...store.get('seenReminders', []), ...reminders.map(reminderKey)])].slice(-300));
    paint();
    s.el.querySelector('button')?.focus();
  }
  return btn;
}
