// Admin dashboard: the whole office on one screen for admins and managers.
// Needs attention first, then key numbers, then charts and lists. Every tile and row links to the
// page where the work is done.
import { h, icon, localDateStr, timeAgo, PRIORITY_LABEL, STATUS_LABEL } from '../dom.js';
import { get } from '../api.js';
import { store } from '../state.js';
import { loading } from '../components.js';
import { groupedChart, hbarChart } from '../charts.js';
import { defaultsFilters } from './home.js';
import { fmtMoney } from './expenses.js';
import { openAsset } from './assets.js';
import { openEmployee } from './employees.js';

const fmtDay = (iso, today) => {
  const diff = Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  return new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
};
const fmtMonth = (ym) => new Date(`${ym}-01T00:00:00`).toLocaleDateString(undefined, { month: 'short', year: '2-digit' });
const fmtWeek = (d) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

const ACTION = {
  created: 'created', updated: 'changed', status: 'moved', assigned: 'handed over', returned: 'returned', transferred: 'transferred',
  deleted: 'removed', restored: 'restored', commented: 'commented on', completed: 'completed', maintenance_opened: 'started work on',
  maintenance_closed: 'finished work on', checklist_done: 'ticked a step for', checklist_added: 'added a step for', file_added: 'added a document to',
  retired: 'retired', approval_requested: 'asked approval for', approved: 'approved', rejected: 'rejected',
};

export default {
  title: 'Dashboard',
  async render(el, ctx) {
    const body = h('div', {}, loading());
    const updated = h('span', { class: 'muted small', 'data-testid': 'dash-updated' });
    el.append(
      h('div', { class: 'page-head' },
        h('div', {}, h('h1', {}, 'Dashboard'), h('div', { class: 'muted small' }, 'The office at a glance: work, people, equipment and money.')),
        h('div', { class: 'row-gap' }, updated, h('button', { class: 'btn btn-outline', type: 'button', 'data-testid': 'dash-refresh', onclick: () => load() }, icon('restore'), 'Refresh'))),
      body);

    const goTasks = (filters) => { store.set('listFilters', { ...defaultsFilters(), ...filters }); ctx.navigate('/tasks'); };
    const goAssets = (filters) => { store.set('assetFilters', { status: 'in_use', category: '', warranty: '', ...filters }); ctx.navigate('/assets'); };
    const goOffice = (tab) => { store.set('officeTab', tab); ctx.navigate('/office'); };
    const ATTENTION_GO = {
      overdue: () => goTasks({ due: 'overdue' }),
      unassigned: () => goTasks({ assignee: 'none' }),
      approvals: () => ctx.navigate('/home'),
      leaver_assets: () => goAssets({ status: 'assigned' }),
      repairs: () => goAssets({ status: 'repair' }),
      warranty: () => goAssets({ warranty: 'expiring', status: '' }),
      requests: () => goOffice('requests'),
      low_stock: () => goOffice('supplies'),
      bills_overdue: () => goOffice('bills'),
      offboarding: () => { store.set('empFilters', { status: 'left', department: '' }); ctx.navigate('/employees'); },
    };

    async function load() {
      const today = localDateStr();
      const d = await get(`/dashboard?today=${today}`);
      const cats = d.expenses ? Object.fromEntries((await get('/expenses/meta')).categories.map((c) => [c.value, c.label])) : {};
      updated.textContent = `Updated ${new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
      const t = d.tasks;

      const tile = (key, label, value, sub, onClick, cls = '') => h('button', { class: `card stat dash-stat ${cls}`, type: 'button', 'data-testid': `dash-${key}`, onclick: onClick },
        h('span', { class: 'lbl' }, label), h('span', { class: 'num' }, String(value)), sub ? h('span', { class: 'muted small' }, sub) : null);
      const spentChange = d.expenses && d.expenses.lastMonthSpent ? Math.round(((d.expenses.spent - d.expenses.lastMonthSpent) / d.expenses.lastMonthSpent) * 100) : null;
      const tiles = h('div', { class: 'grid-stats dash-tiles' },
        tile('open', 'Open tasks', t.open, `${t.inProgress} in progress · ${t.review} in review`, () => goTasks({})),
        tile('overdue', 'Overdue', t.overdue, t.overdue ? 'past their due date' : 'nothing late', () => goTasks({ due: 'overdue' }), t.overdue ? 'attention' : ''),
        tile('today', 'Due today', t.dueToday, `${t.dueWeek} more in the next 7 days`, () => goTasks({ due: 'today' })),
        tile('done', 'Completed', t.doneThisMonth, 'this month', () => goTasks({ status: 'done' }), 'brand'),
        tile('staff', 'Employees', d.employees.current, d.employees.total ? `${d.employees.onLeave} on leave · ${d.employees.probation} on probation` : 'none added yet', () => ctx.navigate('/employees')),
        tile('assets', 'Assets in use', d.assets.assigned, d.assets.total ? `${d.assets.available} available · ${d.assets.repair} in repair` : 'none added yet', () => ctx.navigate('/assets')),
        d.expenses ? tile('spent', 'Spent this month', fmtMoney(d.expenses.spent),
          spentChange === null ? `${d.expenses.entries} entries` : `${spentChange > 0 ? '+' : ''}${spentChange}% vs last month`, () => ctx.navigate('/expenses')) : null);

      const attention = d.attention.length
        ? h('section', { class: 'card card-pad dash-attention', 'data-testid': 'dash-attention' },
          h('h2', {}, icon('alert'), ' Needs attention'),
          h('ul', { class: 'dash-list' }, d.attention.map((a) => h('li', { 'data-key': a.key },
            h('button', { class: 'link-like', type: 'button', onclick: ATTENTION_GO[a.key] }, h('b', {}, String(a.count)), ` ${a.label}`), icon('chevronRight')))))
        : h('section', { class: 'card card-pad dash-clear', 'data-testid': 'dash-attention-clear' }, icon('check'), ' Nothing needs attention right now.');

      const card = (testid, title, ...kids) => h('section', { class: 'card card-pad report-card', 'data-testid': testid }, h('h2', {}, title), ...kids);
      const statusRows = ['todo', 'in_progress', 'review', 'done'].map((k) => ({ key: k, n: { todo: t.todo, in_progress: t.inProgress, review: t.review, done: t.done }[k] }));

      const upcoming = card('dash-upcoming', 'Coming up (next 14 days)', d.upcoming.length
        ? h('ul', { class: 'dash-list' }, d.upcoming.map((u) => h('li', { 'data-kind': u.kind },
          h('span', { class: 'dash-when' }, fmtDay(u.date, today)),
          h('button', {
            class: 'link-like grow', type: 'button',
            onclick: () => (u.kind === 'task' ? ctx.openTask(u.id) : u.kind === 'warranty' ? openAsset(u.id) : u.kind === 'bill' ? goOffice('bills') : openEmployee(u.id)),
          }, u.title),
          u.kind === 'task' ? h('span', { class: 'muted small' }, [PRIORITY_LABEL[u.priority], u.who ?? 'unassigned'].join(' · ')) : h('span', { class: 'chip' }, { warranty: 'Warranty', bill: 'Bill' }[u.kind] ?? 'Joining'))))
        : h('p', { class: 'muted' }, 'Nothing due in the next two weeks.'));

      const activity = card('dash-activity', 'Recent activity', d.activity.length
        ? h('ul', { class: 'dash-list' }, d.activity.map((a) => h('li', {},
          h('span', { class: 'grow' }, h('b', {}, a.who ?? 'System'), ` ${ACTION[a.action] ?? a.action.replace(/_/g, ' ')} `,
            h('button', { class: 'link-like', type: 'button', onclick: () => (a.kind === 'task' ? ctx.openTask(a.ref) : a.kind === 'asset' ? openAsset(a.ref) : openEmployee(a.ref)) }, a.title)),
          h('span', { class: 'muted small' }, timeAgo(a.created_at)))))
        : h('p', { class: 'muted' }, 'No changes yet.'));

      body.replaceChildren(
        tiles,
        attention,
        h('div', { class: 'report-grid' },
          card('dash-weekly', 'Tasks created vs completed', groupedChart({
            items: t.weekly, series: [{ key: 'created', label: 'Created' }, { key: 'completed', label: 'Completed' }],
            xLabel: (w) => fmtWeek(w.week), title: (w) => `Week of ${fmtWeek(w.week)}`, caption: 'Tasks created and completed per week, last 8 weeks', firstColumn: 'Week starting',
          })),
          card('dash-status', 'Tasks by status', hbarChart({ rows: statusRows, value: (r) => r.n, label: (r) => STATUS_LABEL[r.key], caption: 'Tasks by status', valueName: 'Tasks' })),
          d.expenses ? card('dash-expenses', 'Monthly expenses', groupedChart({
            items: d.expenses.byMonth, series: [{ key: 'spent', label: 'Spent' }, { key: 'received', label: 'Received' }],
            xLabel: (m) => fmtMonth(m.month), title: (m) => fmtMonth(m.month), format: fmtMoney, tick: (n) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n)),
            caption: 'Money spent and received per month, last 6 months', firstColumn: 'Month',
          })) : null,
          d.expenses ? card('dash-categories', 'Spent this month by category', hbarChart({ rows: d.expenses.byCategory, value: (r) => r.amount, label: (r) => cats[r.category] ?? r.category, format: fmtMoney, caption: 'Money spent this month by category', valueName: 'Spent' })) : null,
          upcoming,
          reportsCard(d.reports ?? [], ctx),
          activity,
          d.employees.byDepartment.length ? card('dash-departments', 'Staff by department', hbarChart({ rows: d.employees.byDepartment, value: (r) => r.n, label: (r) => r.name, caption: 'Current staff by department', valueName: 'People' })) : null));
    }
    await load();
  },
};

// Latest automatic reports: open the Reports page or download the PDF straight away.
const KIND_NAME = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', custom: 'Custom' };
const fmtD = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
function reportsCard(runs, ctx) {
  const open = () => { store.set('reportsTab', 'auto'); ctx.navigate('/reports'); };
  return h('section', { class: 'card card-pad report-card', 'data-testid': 'dash-reports' }, h('h2', {}, 'Latest reports'),
    runs.length ? h('ul', { class: 'dash-list' }, runs.map((r) => h('li', {},
      h('button', { class: 'link-like grow', type: 'button', onclick: open },
        `${KIND_NAME[r.kind]} · ${r.kind === 'monthly' ? new Date(`${r.from}T00:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) : r.from === r.to ? fmtD(r.from) : `${fmtD(r.from)} – ${fmtD(r.to)}`}`),
      h('a', { class: 'btn btn-sm btn-ghost', href: `/api/auto-reports/${r.id}/download?format=pdf`, download: '', 'aria-label': 'Download PDF' }, icon('download'), 'PDF'))))
      : h('p', { class: 'muted small' }, 'No reports yet. ', h('button', { class: 'link-like', type: 'button', onclick: open }, 'Switch on daily, weekly or monthly reports'), '.'));
}
