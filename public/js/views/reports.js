// Reports for managers and admins: throughput, overdue by person and category, time to finish.
// Charts are plain SVG built with the DOM (no inline styles, no libraries). Every chart has a
// hover tooltip, value labels and a "Show as table" view, so colour is never the only cue.
import { h, icon, localDateStr, PRIORITY_LABEL } from '../dom.js';
import { get } from '../api.js';
import { store } from '../state.js';
import { loading, emptyState } from '../components.js';
import { toast } from '../ui.js';

const NS = 'http://www.w3.org/2000/svg';
const s = (tag, attrs = {}, ...kids) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) el.setAttribute(k, String(v));
  for (const k of kids.flat()) if (k !== null && k !== undefined) el.append(k);
  return el;
};
const PERIODS = [[7, 'Last 7 days'], [30, 'Last 30 days'], [90, 'Last 90 days'], [180, 'Last 6 months'], [365, 'Last 12 months']];
const fmtHours = (x) => (x === null || x === undefined ? '—' : x < 1 ? `${Math.round(x * 60)} min` : x < 48 ? `${Math.round(x * 10) / 10} h` : `${Math.round(x / 24 * 10) / 10} days`);
const fmtWeek = (d) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** Bar with a 4px rounded data end; the baseline end stays square. */
function barPath(x, y, w, hgt, horizontal = false) {
  const r = Math.min(4, horizontal ? hgt / 2 : w / 2, horizontal ? w : hgt);
  if (hgt <= 0 || w <= 0) return '';
  if (horizontal) return `M${x},${y}h${w - r}a${r},${r} 0 0 1 ${r},${r}v${hgt - 2 * r}a${r},${r} 0 0 1 -${r},${r}h-${w - r}z`;
  return `M${x},${y + hgt}v-${hgt - r}a${r},${r} 0 0 1 ${r},-${r}h${w - 2 * r}a${r},${r} 0 0 1 ${r},${r}v${hgt - r}z`;
}
/** A whole-number tick step so the axis has 4 even ticks: 1, 2, 5, 10, 20, 50... */
const niceStep = (max) => {
  const raw = Math.max(1, max / 4);
  const p = 10 ** Math.floor(Math.log10(raw));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
};

/** Draw at the container's real width (so text keeps its size) and redraw when it changes. */
function responsive(draw) {
  const host = h('div', { class: 'chart-host' });
  let last = 0;
  const render = () => {
    const w = Math.round(host.clientWidth);
    if (!w || Math.abs(w - last) < 4) return;
    last = w;
    host.replaceChildren(draw(w));
  };
  const ro = new ResizeObserver(() => requestAnimationFrame(render));
  ro.observe(host);
  return host;
}

function tooltipHost() {
  const tip = h('div', { class: 'chart-tip', role: 'status', hidden: true });
  const show = (wrap, evt, lines) => {
    tip.replaceChildren(...lines.map((l, i) => h('div', { class: i ? '' : 'tip-title' }, l)));
    tip.hidden = false;
    const box = wrap.getBoundingClientRect();
    const x = Math.min(Math.max(evt.clientX - box.left + 12, 0), box.width - tip.offsetWidth);
    tip.style.left = `${x}px`;
    tip.style.top = `${Math.max(evt.clientY - box.top - tip.offsetHeight - 10, 0)}px`;
  };
  return { tip, show, hide: () => { tip.hidden = true; } };
}

function tableView(caption, head, rows) {
  return h('details', { class: 'chart-table' },
    h('summary', {}, 'Show as table'),
    h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
      h('caption', { class: 'sr-only' }, caption),
      h('thead', {}, h('tr', {}, head.map((x) => h('th', { scope: 'col' }, x)))),
      h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c, i) => (i ? h('td', {}, String(c)) : h('th', { scope: 'row' }, String(c))))))))));
}

/** Grouped columns: created (slot 1) and completed (slot 2) per week. */
function weeklyChart(weeks) {
  return h('div', {},
    h('div', { class: 'chart-legend' }, h('span', {}, h('i', { class: 'key key-1' }), 'Created'), h('span', {}, h('i', { class: 'key key-2' }), 'Completed')),
    responsive((width) => weeklySvg(weeks, width)),
    tableView('Tasks per week', ['Week starting', 'Created', 'Completed'], weeks.map((w) => [w.week, w.created, w.completed])));
}

function weeklySvg(weeks, W) {
  const H = W < 500 ? 200 : 240; const L = 32; const B = 26; const T = 10;
  const step = niceStep(Math.max(1, ...weeks.flatMap((w) => [w.created, w.completed])));
  const max = step * 4;
  const plotW = W - L - 8; const plotH = H - B - T;
  const group = plotW / weeks.length;
  const bw = Math.max(3, Math.min(22, (group - 10) / 2));
  const y = (v) => T + plotH - (v / max) * plotH;
  const { tip, show, hide } = tooltipHost();
  const wrap = h('div', { class: 'chart-wrap' });
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'chart', role: 'img', 'aria-label': `Tasks created and completed per week, ${weeks.length} weeks` });
  for (let i = 0; i <= 4; i += 1) {
    const v = step * i;
    svg.append(s('line', { x1: L, x2: W - 8, y1: y(v), y2: y(v), class: i ? 'grid' : 'axis' }),
      s('text', { x: L - 6, y: y(v) + 4, class: 'tick', 'text-anchor': 'end' }, String(v)));
  }
  const every = Math.ceil(weeks.length / Math.max(2, Math.floor(W / 80)));
  weeks.forEach((w, i) => {
    const gx = L + i * group + (group - (bw * 2 + 2)) / 2;
    svg.append(
      s('path', { d: barPath(gx, y(w.created), bw, T + plotH - y(w.created)), class: 'mark-1' }),
      s('path', { d: barPath(gx + bw + 2, y(w.completed), bw, T + plotH - y(w.completed)), class: 'mark-2' }));
    if (i % every === 0 || i === weeks.length - 1) svg.append(s('text', { x: L + i * group + group / 2, y: H - 8, class: 'tick', 'text-anchor': 'middle' }, fmtWeek(w.week)));
    // Hit target: the whole column, taller and wider than the bars.
    const hit = s('rect', { x: L + i * group, y: T, width: group, height: plotH, class: 'hit', tabindex: 0, 'aria-label': `Week of ${fmtWeek(w.week)}: ${w.created} created, ${w.completed} completed` });
    const lines = [`Week of ${fmtWeek(w.week)}`, `Created: ${w.created}`, `Completed: ${w.completed}`];
    hit.addEventListener('mousemove', (e) => show(wrap, e, lines));
    hit.addEventListener('focus', () => { const r = hit.getBoundingClientRect(); show(wrap, { clientX: r.left + r.width / 2, clientY: r.top + 20 }, lines); });
    hit.addEventListener('mouseleave', hide);
    hit.addEventListener('blur', hide);
    svg.append(hit);
  });
  wrap.append(svg, tip);
  return wrap;
}

/** Horizontal bars, one series (slot 1), value label at the end of each bar. Top 8 + "Others". */
function hbarChart({ rows, value, label, format = String, caption, valueName }) {
  let data = rows.filter((r) => value(r) > 0);
  if (!data.length) return h('p', { class: 'muted small chart-empty' }, 'Nothing to show for this period.');
  data.sort((a, b) => value(b) - value(a));
  if (data.length > 8) {
    const rest = data.slice(7);
    data = [...data.slice(0, 7), { __other: true, name: `Others (${rest.length})`, __v: rest.reduce((a, r) => a + value(r), 0) }];
  }
  const val = (r) => (r.__other ? r.__v : value(r));
  const name = (r) => (r.__other ? r.name : label(r));
  return h('div', {}, responsive((W) => hbarSvg({ data, val, name, format, caption, valueName, W })),
    tableView(caption, ['Name', valueName], data.map((r) => [name(r), format(val(r))])));
}

function hbarSvg({ data, val, name, format, caption, valueName, W }) {
  const row = 32; const L = Math.min(150, Math.round(W * 0.34)); const R = 72; const H = data.length * row + 6;
  const maxChars = Math.max(8, Math.floor((L - 14) / 7.2));
  const max = Math.max(...data.map(val));
  const { tip, show, hide } = tooltipHost();
  const wrap = h('div', { class: 'chart-wrap' });
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'chart', role: 'img', 'aria-label': caption });
  data.forEach((r, i) => {
    const yy = 3 + i * row;
    const bw = Math.max(2, ((W - L - R) * val(r)) / max);
    const n = name(r);
    svg.append(
      s('text', { x: L - 10, y: yy + row / 2 + 4, class: 'cat', 'text-anchor': 'end' }, n.length > maxChars ? `${n.slice(0, maxChars - 1)}…` : n),
      s('path', { d: barPath(L, yy + 7, bw, row - 14, true), class: 'mark-1' }),
      s('text', { x: L + bw + 8, y: yy + row / 2 + 4, class: 'val' }, format(val(r))));
    const lines = [n, `${valueName}: ${format(val(r))}`];
    const hit = s('rect', { x: 0, y: yy, width: W, height: row, class: 'hit', tabindex: 0, 'aria-label': `${n}: ${format(val(r))}` });
    hit.addEventListener('mousemove', (e) => show(wrap, e, lines));
    hit.addEventListener('focus', () => { const b = hit.getBoundingClientRect(); show(wrap, { clientX: b.left + L, clientY: b.top + 8 }, lines); });
    hit.addEventListener('mouseleave', hide);
    hit.addEventListener('blur', hide);
    svg.append(hit);
  });
  wrap.append(svg, tip);
  return wrap;
}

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
