// Reports for managers and admins: throughput, overdue by person and category, time to finish.
// Charts are plain SVG built with the DOM (no inline styles, no libraries). Every chart has a
// hover tooltip, value labels and a "Show as table" view, so colour is never the only cue.
import { h, icon, localDateStr, PRIORITY_LABEL } from '../dom.js';
import { get, post, put, del } from '../api.js';
import { store } from '../state.js';
import { loading, emptyState } from '../components.js';
import { toast, toastError, confirmDialog } from '../ui.js';
import { pageModal, select, input, labelled, formDialog } from '../records.js';
import { groupedChart, hbarChart } from '../charts.js';

const PERIODS = [['today', 'Today'], ['yesterday', 'Yesterday'], [7, 'Last 7 days'], [30, 'Last 30 days'], [90, 'Last 90 days'], [180, 'Last 6 months'], [365, 'Last 12 months'], ['custom', 'Custom dates…']];
const fmtHours = (x) => (x === null || x === undefined ? '—' : x < 1 ? `${Math.round(x * 60)} min` : x < 48 ? `${Math.round(x * 10) / 10} h` : `${Math.round(x / 24 * 10) / 10} days`);
const fmtWeek = (d) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** Created (slot 1) and completed (slot 2) per week. */
const weeklyChart = (weeks) => groupedChart({
  items: weeks, series: [{ key: 'created', label: 'Created' }, { key: 'completed', label: 'Completed' }],
  xLabel: (w) => fmtWeek(w.week), title: (w) => `Week of ${fmtWeek(w.week)}`, caption: 'Tasks created and completed per week', firstColumn: 'Week starting',
});

/** Created (slot 1) and completed (slot 2) per day. */
const dailyChart = (days) => groupedChart({
  items: days, series: [{ key: 'created', label: 'Created' }, { key: 'completed', label: 'Completed' }],
  xLabel: (x) => fmtWeek(x.day), title: (x) => new Date(`${x.day}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }),
  caption: 'Tasks created and completed per day', firstColumn: 'Day',
});
const fmtDay = (d) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const addDays = (d, n) => { const x = new Date(`${d}T00:00:00`); x.setDate(x.getDate() + n); return localDateStr(x); };

function tile(label, value, sub, cls = '') {
  return h('div', { class: `card stat ${cls}`, 'data-testid': `report-${label.toLowerCase().replace(/[^a-z]+/g, '-')}` },
    h('span', { class: 'lbl' }, label), h('span', { class: 'num' }, value), sub ? h('span', { class: 'muted small' }, sub) : null);
}

export default {
  title: 'Reports',
  async render(el) {
    const TABS = [['analytics', 'Task analytics'], ['auto', 'Automatic reports']];
    let tab = store.get('reportsTab', 'analytics');
    if (!TABS.some(([k]) => k === tab)) tab = 'analytics';
    const box = h('div', {});
    const tabs = h('div', { class: 'tabs', role: 'tablist' });
    const drawTabs = () => tabs.replaceChildren(...TABS.map(([k, l]) => h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(tab === k), 'data-tab': k,
      onclick: () => { tab = k; store.set('reportsTab', k); drawTabs(); show(); },
    }, l)));
    el.append(h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Reports'),
      h('div', { class: 'muted small' }, 'Task analytics, and daily, weekly and monthly office reports made for you.'))), tabs, box);
    const show = async () => {
      box.replaceChildren(loading());
      try { await (tab === 'auto' ? autoReports(box) : analytics(box)); } catch (err) { box.replaceChildren(h('p', { class: 'field-error' }, err.message)); }
    };
    drawTabs();
    await show();
  },
};

async function analytics(el) {
  el.replaceChildren();
  {
    let pick = store.get('reportDays', 30);
    if (!PERIODS.some(([v]) => v === pick)) pick = 30;
    const saved = store.get('reportRange', null);
    const body = h('div', {});
    const period = h('select', { class: 'select', 'aria-label': 'Report period', 'data-testid': 'report-period' },
      PERIODS.map(([v, l]) => h('option', { value: v, selected: v === pick }, l)));
    const fromIn = h('input', { class: 'input', type: 'date', 'aria-label': 'From', 'data-testid': 'report-from', max: localDateStr(), value: saved?.from ?? addDays(localDateStr(), -6) });
    const toIn = h('input', { class: 'input', type: 'date', 'aria-label': 'To', 'data-testid': 'report-to', max: localDateStr(), value: saved?.to ?? localDateStr() });
    const rangeErr = h('span', { class: 'field-error', 'data-testid': 'report-range-error', hidden: true });
    const applyBtn = h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'report-apply', onclick: () => {
      rangeErr.hidden = true;
      if (!fromIn.value || !toIn.value) { rangeErr.textContent = 'Choose both dates.'; rangeErr.hidden = false; return; }
      if (fromIn.value > toIn.value) { rangeErr.textContent = '"From" must be on or before "To".'; rangeErr.hidden = false; return; }
      store.set('reportRange', { from: fromIn.value, to: toIn.value });
      load();
    } }, 'Show');
    const range = h('div', { class: 'report-range', 'data-testid': 'report-range', hidden: pick !== 'custom' },
      h('label', { class: 'report-range-field' }, h('span', { class: 'muted small' }, 'From'), fromIn),
      h('label', { class: 'report-range-field' }, h('span', { class: 'muted small' }, 'To'), toIn), applyBtn, rangeErr);
    // The query for the chosen period: a number of days, one day, or a range of the viewer's dates.
    const query = () => {
      const today = localDateStr();
      const tz = new Date().getTimezoneOffset();
      if (pick === 'today') return `from=${today}&to=${today}&tz=${tz}&today=${today}`;
      if (pick === 'yesterday') { const y = addDays(today, -1); return `from=${y}&to=${y}&tz=${tz}&today=${today}`; }
      if (pick === 'custom') return `from=${fromIn.value}&to=${toIn.value}&tz=${tz}&today=${today}`;
      return `days=${pick}&today=${today}`;
    };
    period.addEventListener('change', () => {
      pick = /^\d+$/.test(period.value) ? Number(period.value) : period.value;
      store.set('reportDays', pick);
      range.hidden = pick !== 'custom';
      if (pick !== 'custom') load(); else fromIn.focus();
    });
    const dl = (format) => {
      const a = h('a', { href: `/api/reports/export?format=${format}&${query()}`, download: '' });
      document.body.append(a); a.click(); a.remove();
      toast(`Downloading report (${{ csv: 'CSV', xlsx: 'Excel', pdf: 'PDF' }[format]})…`);
    };
    el.append(
      h('div', { class: 'toolbar' }, h('span', { class: 'muted small grow' }, 'Done, late and time to finish.'), period,
        h('button', { class: 'btn btn-outline', type: 'button', 'data-testid': 'report-csv', onclick: () => dl('csv') }, icon('download'), 'CSV'),
        h('button', { class: 'btn btn-outline', type: 'button', 'data-testid': 'report-xlsx', onclick: () => dl('xlsx') }, icon('download'), 'Excel'),
        h('button', { class: 'btn btn-outline', type: 'button', 'data-testid': 'report-pdf', onclick: () => dl('pdf') }, icon('download'), 'PDF')),
      range,
      body);

    async function load() {
      body.replaceChildren(loading());
      let r;
      try { r = await get(`/reports?${query()}`); } catch (err) { body.replaceChildren(h('p', { class: 'field-error' }, err.message)); return; }
      const sm = r.summary;
      const span = r.ranged ? (r.from === r.to ? fmtDay(r.from) : `${fmtWeek(r.from)} – ${fmtWeek(r.to)}, ${r.to.slice(0, 4)}`) : `Last ${r.days} days`;
      body.replaceChildren(h('p', { class: 'report-span', 'data-testid': 'report-span' }, span));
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
        r.daily && r.daily.length > 1
          ? h('section', { class: 'card card-pad report-card', 'data-testid': 'chart-daily' }, h('h2', {}, 'Created vs completed per day'), dailyChart(r.daily))
          : r.daily ? null : h('section', { class: 'card card-pad report-card', 'data-testid': 'chart-weekly' }, h('h2', {}, 'Created vs completed per week'), weeklyChart(r.weekly)),
        doneListCard(r),
        h('div', { class: 'report-grid' },
          h('section', { class: 'card card-pad report-card', 'data-testid': 'chart-person' }, h('h2', {}, 'Overdue by person'),
            hbarChart({ rows: r.byPerson, value: (g) => g.overdue, label: (g) => g.name, caption: 'Overdue open tasks by person', valueName: 'Overdue' })),
          h('section', { class: 'card card-pad report-card', 'data-testid': 'chart-category' }, h('h2', {}, 'Overdue by category'),
            hbarChart({ rows: r.byCategory, value: (g) => g.overdue, label: (g) => g.name, caption: 'Overdue open tasks by category', valueName: 'Overdue' })),
          h('section', { class: 'card card-pad report-card', 'data-testid': 'chart-finish' }, h('h2', {}, 'Median time to finish by priority'),
            hbarChart({ rows: r.byPriority, value: (g) => g.medianHours ?? 0, label: (g) => PRIORITY_LABEL[g.key], format: fmtHours, caption: 'Median time from created to done, by priority', valueName: 'Median time' })),
          h('section', { class: 'card card-pad report-card', 'data-testid': 'chart-done-person' }, h('h2', {}, 'Completed by person'),
            hbarChart({ rows: r.byPerson, value: (g) => g.done, label: (g) => g.name, caption: `Tasks completed by person, ${span}`, valueName: 'Completed' }))));
    }
    await load();
  }
}

/** What was finished in the chosen period (newest first, up to 100). */
function doneListCard(r) {
  const when = (ms) => new Date(ms).toLocaleString(undefined, r.ranged && r.from === r.to ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return h('section', { class: 'card card-pad report-card', 'data-testid': 'report-done-list' },
    h('h2', {}, `Finished in this period (${r.summary.completed})`),
    r.doneList.length
      ? h('ul', { class: 'report-done' }, r.doneList.map((t) => h('li', {},
        h('a', { href: `#/tasks?task=${t.id}`, class: 'report-done-title' }, t.title),
        h('span', { class: 'muted small' }, [t.assignee ?? 'Unassigned', when(t.completed_at)].join(' · ')),
        t.late ? h('span', { class: 'chip chip-accent' }, 'late') : null)))
      : h('p', { class: 'muted' }, 'Nothing was finished in this period.'),
    r.summary.completed > r.doneList.length ? h('p', { class: 'muted small' }, `Showing the latest ${r.doneList.length}. Download the report for all of them.`) : null);
}

// ---------- automatic reports ----------
const KIND = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', custom: 'Custom' };
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const HOURS = Array.from({ length: 24 }, (_, i) => ({ value: i, label: `${String(i).padStart(2, '0')}:00` }));
const browserZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };
const fmtWhen = (ms) => new Date(ms).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const COVERS = { daily: 'covers the day before', weekly: 'covers the last Monday to Sunday', monthly: 'covers the last month' };

async function autoReports(el) {
  const d = await get('/auto-reports');
  const zone = browserZone();
  const schedCard = h('section', { class: 'card card-pad', 'data-testid': 'auto-schedules' });
  const list = h('div', {});

  function drawSchedules() {
    if (!d.canEdit) {
      const on = d.schedules.filter((s) => s.enabled);
      schedCard.replaceChildren(h('h2', {}, 'Automatic reports'), h('p', { class: 'muted' }, on.length
        ? `${on.map((s) => KIND[s.kind]).join(', ')} report${on.length === 1 ? ' is' : 's are'} made automatically. An admin sets the schedule.`
        : 'No automatic reports are switched on yet. An admin can switch them on here.'));
      return;
    }
    const save = async (s, changes) => {
      try {
        const r = await put(`/auto-reports/schedules/${s.kind}`, { version: s.version || undefined, timezone: zone, ...changes });
        Object.assign(s, r.schedule);
        if (r.made.length) toast(`${KIND[s.kind]} report is on. The latest one is ready below.`, { type: 'success' });
        else toast(changes.enabled === false ? `${KIND[s.kind]} report switched off` : 'Schedule saved', { type: 'success' });
        if (r.made.length) await reloadList();
      } catch (err) { toastError(err); }
      drawSchedules();
    };
    const first = d.schedules[0];
    const row = (s) => {
      const sel = (name, opts, value, label) => {
        const x = select(name, opts, value, { 'aria-label': label, 'data-testid': `sched-${s.kind}-${name}` });
        x.addEventListener('change', () => save(s, { [name]: Number(x.value) }));
        return x;
      };
      return h('li', { class: 'sched-row', 'data-kind': s.kind },
        h('label', { class: 'switch-row' }, h('input', { type: 'checkbox', checked: s.enabled, 'data-testid': `sched-${s.kind}-on`, onchange: (e) => save(s, { enabled: e.target.checked }) }), h('b', {}, `${KIND[s.kind]} report`)),
        h('span', { class: 'sched-when' },
          s.kind === 'weekly' ? ['Every ', sel('weekday', WEEKDAYS.map((w, i) => ({ value: i + 1, label: w })), s.weekday, 'Day of the week'), ' at '] : null,
          s.kind === 'monthly' ? ['On day ', sel('monthday', Array.from({ length: 28 }, (_, i) => ({ value: i + 1, label: String(i + 1) })), s.monthday, 'Day of the month'), ' at '] : null,
          s.kind === 'daily' ? 'Every day at ' : null,
          sel('hour', HOURS, s.hour, 'Time'),
          h('span', { class: 'muted small' }, ` · ${COVERS[s.kind]}`)),
        h('span', { class: 'muted small', 'data-testid': `sched-${s.kind}-next` }, s.enabled && s.next ? `Next: ${fmtWhen(s.next)}` : 'Off'));
    };
    const who = select('recipients', [{ value: 'admins', label: 'Admins' }, { value: 'admins_managers', label: 'Admins and managers' }], first.recipients, { 'aria-label': 'Who gets the reports', 'data-testid': 'sched-recipients' });
    who.addEventListener('change', async () => { for (const s of d.schedules) await save(s, { recipients: who.value }); });
    const email = h('input', { type: 'checkbox', checked: first.email, disabled: !d.emailReady, 'data-testid': 'sched-email', onchange: async (e) => { for (const s of d.schedules) await save(s, { email: e.target.checked }); } });
    schedCard.replaceChildren(
      h('h2', {}, 'Automatic reports'),
      h('p', { class: 'muted small' }, 'Switch on the reports you want. Each one covers tasks, spending, bills, office requests, equipment, stock and people, and is saved here as PDF and Excel. Everyone who gets it is told in the bell and on the dashboard.'),
      h('ul', { class: 'rec-list sched-list' }, d.schedules.map(row)),
      h('div', { class: 'sched-foot' },
        h('label', { class: 'field-inline' }, 'Send to ', who),
        h('label', { class: 'switch-row small' }, email, 'Also email a PDF copy'),
        h('span', { class: 'muted small' }, d.emailReady ? `Times are in ${first.timezone === 'UTC' && !d.schedules.some((s) => s.enabled) ? zone : first.timezone}.` : `Email needs the SMTP settings on the server (see the deploy guide). Times are in ${zone}.`)));
  }

  async function reloadList() {
    const r = await get('/auto-reports');
    d.runs = r.runs;
    drawList();
  }
  function drawList() {
    if (!d.runs.length) {
      list.replaceChildren(h('div', { class: 'card' }, emptyState({ iconName: 'chart', title: 'No reports yet', text: d.canEdit ? 'Switch on a report above, or make one now.' : 'Reports appear here when an admin makes them.' })));
      return;
    }
    const dl = (r, format) => h('a', { class: 'btn btn-sm btn-outline', href: `/api/auto-reports/${r.id}/download?format=${format}`, download: '', 'data-testid': `run-${format}` }, icon('download'), format === 'pdf' ? 'PDF' : 'Excel');
    list.replaceChildren(h('div', { class: 'card table-wrap cards' }, h('table', { class: 'table rec-table', 'data-testid': 'run-table' },
      h('thead', {}, h('tr', {}, ['Report', 'Highlights', 'Made', ''].map((x) => h('th', { scope: 'col' }, x)))),
      h('tbody', {}, d.runs.map((r) => h('tr', { 'data-testid': 'run-row', 'data-kind': r.kind },
        h('td', { class: 'rec-name' }, h('button', { class: 'link-like', type: 'button', onclick: () => viewReport(r.id) }, h('b', {}, r.title))),
        h('td', { 'data-label': 'Highlights' }, [
          `${r.headline.completed} done`, r.headline.overdue ? `${r.headline.overdue} overdue` : null,
          r.headline.spent !== null && r.headline.spent !== undefined ? `Rs ${Number(r.headline.spent).toLocaleString('en-US')} spent` : null,
          r.headline.attention ? `${r.headline.attention} need attention` : null,
        ].filter(Boolean).join(' · ')),
        h('td', { 'data-label': 'Made' }, fmtWhen(r.created_at), h('div', { class: 'muted small' }, r.trigger === 'schedule' ? 'Automatic' : 'Made by hand')),
        h('td', { class: 'run-actions' }, dl(r, 'pdf'), dl(r, 'xlsx'),
          d.canEdit ? h('button', {
            class: 'btn btn-sm btn-ghost btn-icon', type: 'button', 'aria-label': `Hide ${r.title}`,
            onclick: async () => {
              if (!(await confirmDialog({ title: 'Hide this report?', message: `${r.title}. It stays in the database and is not made again.`, confirmLabel: 'Hide' }))) return;
              try { await del(`/auto-reports/${r.id}`); toast('Report hidden'); await reloadList(); } catch (err) { toastError(err); }
            },
          }, icon('trash')) : null)))))));
  }

  function makeNow() {
    const kindSel = select('kind', [{ value: 'daily', label: 'Yesterday (daily)' }, { value: 'weekly', label: 'Last week, Monday to Sunday' }, { value: 'monthly', label: 'Last month' }, { value: 'custom', label: 'Choose the dates' }], 'weekly');
    const dates = h('div', { class: 'form-grid full', hidden: true },
      labelled('First day', input('from', '', { type: 'date', max: localDateStr() })), labelled('Last day', input('to', localDateStr(), { type: 'date', max: localDateStr() })));
    kindSel.addEventListener('change', () => { dates.hidden = kindSel.value !== 'custom'; });
    return formDialog({
      title: 'Make a report now', label: 'run-now', submitLabel: 'Make report', wide: false,
      fields: [labelled('Period', kindSel), dates],
      submit: (v) => post('/auto-reports/run', { kind: v.kind, timezone: zone, ...(v.kind === 'custom' ? { from: v.from, to: v.to } : {}) }),
    }).then(async (r) => { if (r) { toast(`${r.title} is ready`, { type: 'success' }); await reloadList(); } });
  }

  el.replaceChildren(schedCard,
    h('div', { class: 'toolbar' }, h('h2', { class: 'grow' }, 'Saved reports'),
      d.moneyHidden ? h('span', { class: 'muted small' }, 'Money sections are hidden for your Expenses access.') : null,
      d.canEdit ? h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'run-now', onclick: makeNow }, icon('plus'), 'Make a report now') : null),
    list);
  drawSchedules();
  drawList();
}

async function viewReport(id) {
  let r;
  try { r = await get(`/auto-reports/${id}`); } catch (err) { toastError(err); return; }
  const s = r.snapshot;
  const table = (cols, rows, empty) => (rows.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'table report-table' },
    h('thead', {}, h('tr', {}, cols.map(([c]) => h('th', { scope: 'col' }, c)))),
    h('tbody', {}, rows.map((row) => h('tr', {}, row.map((v, i) => h('td', { class: cols[i]?.[2] === 'right' ? 'num-cell' : '' }, String(v ?? '')))))))) : h('p', { class: 'muted small' }, empty));
  const body = h('div', { class: 'rec-detail', 'data-testid': 'run-detail' },
    h('div', { class: 'rec-actions' },
      h('a', { class: 'btn btn-outline', href: `/api/auto-reports/${id}/download?format=pdf`, download: '' }, icon('download'), 'PDF'),
      h('a', { class: 'btn btn-outline', href: `/api/auto-reports/${id}/download?format=xlsx`, download: '' }, icon('download'), 'Excel'),
      h('span', { class: 'muted small' }, `Made ${new Date(s.madeAt).toLocaleString()} · ${s.timezone}. Numbers marked "now" are as of that moment.`)),
    h('h3', { class: 'rec-sub' }, 'Summary'),
    table([['Area'], ['Measure'], ['Value', 0, 'right']], s.summary.map((x) => [x.area, x.label, x.value]), ''),
    s.sections.map((sec) => [h('h3', { class: 'rec-sub' }, sec.title), sec.note ? h('p', { class: 'muted small' }, sec.note) : null, table(sec.columns, sec.rows, sec.empty)]));
  const m = pageModal({ title: r.title, label: 'report', body });
  m.el.classList.add('modal-wide');
}
