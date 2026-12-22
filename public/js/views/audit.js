import { h, icon, fmtDateTime } from '../dom.js';
import { toast } from '../ui.js';
import { get } from '../api.js';
import { loading } from '../components.js';

const ACTIONS = [['', 'All activity'], ['auth', 'Sign-ins'], ['auth.login_failed', 'Failed sign-ins'], ['auth.2fa', 'Two-step sign-in'], ['task', 'Tasks'], ['attachment', 'Files'], ['approval', 'Approvals'], ['user', 'Users'], ['settings', 'Settings'], ['access.denied', 'Access denied'], ['export', 'Exports']];

export default {
  title: 'Audit log',
  async render(el) {
    let filter = '';
    let lastId = null;
    const tbody = h('tbody', {});
    const more = h('button', { class: 'btn btn-outline', type: 'button', onclick: () => load(true) }, 'Load more');
    el.append(
      h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Audit log'),
        h('div', { class: 'muted small' }, 'A permanent, tamper-proof record of security and admin events. Entries cannot be edited or deleted.')),
      h('select', { class: 'select', style: 'width:auto', 'aria-label': 'Filter audit log', onchange: (e) => { filter = e.target.value; load(false); } },
        ACTIONS.map(([v, l]) => h('option', { value: v }, l)))),
      exportBar(() => filter),
      h('div', { class: 'card table-wrap cards' }, h('table', { class: 'table', 'data-testid': 'audit-table' },
        h('thead', {}, h('tr', {}, ['When', 'Who', 'Action', 'Target', 'IP address'].map((x) => h('th', { scope: 'col' }, x)))), tbody)),
      h('div', { style: 'text-align:center;margin-top:14px' }, more));
    tbody.append(h('tr', {}, h('td', { colspan: 5 }, loading())));

    async function load(append) {
      const p = new URLSearchParams();
      if (filter) p.set('action', filter);
      if (append && lastId) p.set('before', lastId);
      const rows = await get(`/audit?${p}`);
      if (!append) tbody.replaceChildren();
      for (const r of rows) {
        tbody.append(h('tr', {},
          h('td', { 'data-label': 'When' }, fmtDateTime(r.created_at)),
          h('td', { 'data-label': 'Who' }, r.user_email ?? r.details?.email ?? '—'),
          h('td', { 'data-label': 'Action' }, h('code', {}, r.action)),
          h('td', { 'data-label': 'Target' }, r.target ?? '—'),
          h('td', { 'data-label': 'IP' }, r.ip ?? '—')));
      }
      if (!append && !rows.length) tbody.append(h('tr', {}, h('td', { colspan: 5, class: 'muted' }, 'No matching events.')));
      lastId = rows.length ? rows[rows.length - 1].id : lastId;
      more.hidden = rows.length < 100;
    }
    await load(false);
  },
};

/** Download the audit log as CSV or Excel, for the chosen activity and dates. */
function exportBar(getFilter) {
  const from = h('input', { class: 'input', type: 'date', name: 'audit-from', 'aria-label': 'From date' });
  const to = h('input', { class: 'input', type: 'date', name: 'audit-to', 'aria-label': 'To date' });
  const err = h('div', { class: 'field-error', role: 'alert', hidden: true });
  const go = (format) => {
    err.hidden = true;
    if (from.value && to.value && from.value > to.value) { err.textContent = '"From" must be on or before "To".'; err.hidden = false; return; }
    const p = new URLSearchParams({ format });
    if (getFilter()) p.set('action', getFilter());
    if (from.value) p.set('from', from.value);
    if (to.value) p.set('to', to.value);
    const a = h('a', { href: `/api/audit/export?${p}`, download: '' });
    document.body.append(a); a.click(); a.remove();
    toast(`Downloading audit log (${format === 'csv' ? 'CSV' : 'Excel'})…`);
  };
  return h('div', { class: 'card card-pad audit-export', 'data-testid': 'audit-export' },
    h('div', { class: 'toolbar' },
      h('span', { class: 'muted small' }, icon('download'), ' Export'),
      h('label', { class: 'small' }, 'From ', from), h('label', { class: 'small' }, 'To ', to),
      h('button', { class: 'btn btn-outline btn-sm', type: 'button', 'data-testid': 'audit-csv', onclick: () => go('csv') }, 'CSV'),
      h('button', { class: 'btn btn-outline btn-sm', type: 'button', 'data-testid': 'audit-xlsx', onclick: () => go('xlsx') }, 'Excel')),
    err,
    h('div', { class: 'muted small' }, 'Uses the activity filter above. Times are in UTC. The export itself is recorded in the log.'));
}
