// Reports for managers and admins: throughput, overdue by person and category, time to finish.
// Charts are plain SVG built with the DOM (no inline styles, no libraries). Every chart has a
// hover tooltip, value labels and a "Show as table" view, so colour is never the only cue.
import { h, icon, localDateStr, PRIORITY_LABEL } from '../dom.js';
import { get } from '../api.js';
import { store } from '../state.js';
import { loading, emptyState } from '../components.js';
import { toast } from '../ui.js';
import { groupedChart, hbarChart } from '../charts.js';

const PERIODS = [[7, 'Last 7 days'], [30, 'Last 30 days'], [90, 'Last 90 days'], [180, 'Last 6 months'], [365, 'Last 12 months']];
const fmtHours = (x) => (x === null || x === undefined ? '—' : x < 1 ? `${Math.round(x * 60)} min` : x < 48 ? `${Math.round(x * 10) / 10} h` : `${Math.round(x / 24 * 10) / 10} days`);
const fmtWeek = (d) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** Created (slot 1) and completed (slot 2) per week. */
const weeklyChart = (weeks) => groupedChart({
  items: weeks, series: [{ key: 'created', label: 'Created' }, { key: 'completed', label: 'Completed' }],
  xLabel: (w) => fmtWeek(w.week), title: (w) => `Week of ${fmtWeek(w.week)}`, caption: 'Tasks created and completed per week', firstColumn: 'Week starting',
});

function tile(label, value, sub, cls = '') {
  return h('div', { class: `card stat ${cls}`, 'data-testid': `report-${label.toLowerCase().replace(/[^a-z]+/g, '-')}` },
    h('span', { class: 'lbl' }, label), h('span', { class: 'num' }, value), sub ? h('span', { class: 'muted small' }, sub) : null);
}

export default {
  title: 'Reports',
  async render(el) {
    let days = store.get('reportDays', 30);
    const body = h('div', {});
    const period = h('select', { class: 'select', 'aria-label': 'Report period', 'data-testid': 'report-period' },
      PERIODS.map(([d, l]) => h('option', { value: d, selected: d === days }, l)));
    period.addEventListener('change', () => { days = Number(period.value); store.set('reportDays', days); load(); });
    const dl = (format) => {
      const a = h('a', { href: `/api/reports/export?format=${format}&days=${days}&today=${localDateStr()}`, download: '' });
      document.body.append(a); a.click(); a.remove();
      toast(`Downloading report (${format === 'csv' ? 'CSV' : 'Excel'})…`);
    };
    el.append(
      h('div', { class: 'page-head' },
        h('div', {}, h('h1', {}, 'Reports'), h('div', { class: 'muted small' }, 'How work is flowing: what gets done, what is late, and how long tasks take.')),
        h('div', { class: 'row-gap' }, period,
          h('button', { class: 'btn btn-outline', type: 'button', 'data-testid': 'report-csv', onclick: () => dl('csv') }, icon('download'), 'CSV'),
          h('button', { class: 'btn btn-outline', type: 'button', 'data-testid': 'report-xlsx', onclick: () => dl('xlsx') }, icon('download'), 'Excel'))),
      body);

    async function load() {
      body.replaceChildren(loading());
      const r = await get(`/reports?days=${days}&today=${localDateStr()}`);
      const sm = r.summary;
      body.replaceChildren();
      if (!sm.created && !sm.open && !sm.completed) {
        body.append(h('div', { class: 'card' }, emptyState({ iconName: 'chart', title: 'No data yet', text: 'Reports fill in as your team creates and finishes tasks.' })));
        return;
      }
      body.append(
        h('div', { class: 'grid-stats report-tiles' },
          tile('Completed', String(sm.completed), `${sm.created} created`, 'brand'),
          tile('Overdue now', String(sm.overdue), `of ${sm.open} open`, sm.overdue ? 'attention' : ''),
          tile('Median time to finish', fmtHours(sm.medianHoursToFinish), sm.avgHoursToFinish !== null ? `average ${fmtHours(sm.avgHoursToFinish)}` : 'no finished tasks'),
          tile('On time', sm.onTimeRate === null ? '—' : `${sm.onTimeRate}%`, sm.onTimeOf ? `of ${sm.onTimeOf} with a due date` : 'no due dates'),
          tile('Past a time limit', String(sm.pastTimeLimit), sm.timeLimitsMetRate === null ? 'open tasks' : `${sm.timeLimitsMetRate}% of limits met`, sm.pastTimeLimit ? 'attention' : ''),
          tile('Approvals waiting', String(sm.approvalsPending), `${sm.approvalsApproved} approved · ${sm.approvalsRejected} rejected`)),
        h('section', { class: 'card card-pad report-card', 'data-testid': 'chart-weekly' }, h('h2', {}, 'Created vs completed per week'), weeklyChart(r.weekly)),
        h('div', { class: 'report-grid' },
          h('section', { class: 'card card-pad report-card', 'data-testid': 'chart-person' }, h('h2', {}, 'Overdue by person'),
            hbarChart({ rows: r.byPerson, value: (g) => g.overdue, label: (g) => g.name, caption: 'Overdue open tasks by person', valueName: 'Overdue' })),
          h('section', { class: 'card card-pad report-card', 'data-testid': 'chart-category' }, h('h2', {}, 'Overdue by category'),
            hbarChart({ rows: r.byCategory, value: (g) => g.overdue, label: (g) => g.name, caption: 'Overdue open tasks by category', valueName: 'Overdue' })),
          h('section', { class: 'card card-pad report-card', 'data-testid': 'chart-finish' }, h('h2', {}, 'Median time to finish by priority'),
            hbarChart({ rows: r.byPriority, value: (g) => g.medianHours ?? 0, label: (g) => PRIORITY_LABEL[g.key], format: fmtHours, caption: 'Median time from created to done, by priority', valueName: 'Median time' })),
          h('section', { class: 'card card-pad report-card', 'data-testid': 'chart-done-person' }, h('h2', {}, 'Completed by person'),
            hbarChart({ rows: r.byPerson, value: (g) => g.done, label: (g) => g.name, caption: `Tasks completed by person, last ${days} days`, valueName: 'Completed' }))));
    }
    await load();
  },
};
