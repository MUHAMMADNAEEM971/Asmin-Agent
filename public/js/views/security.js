// Security (admins): who signed in, failed attempts, locked accounts and warnings, with export.
// Everything is read from the append-only audit log, so this page can never change history.
import { h, icon, fmtDateTime } from '../dom.js';
import { get, post } from '../api.js';
import { state } from '../state.js';
import { toast, toastError } from '../ui.js';
import { loading, emptyState } from '../components.js';
import { select, exportButton, statTile } from '../records.js';

export default {
  title: 'Security',
  async render(el) {
    const f = { user: '', result: '', q: '' };
    const summary = h('div', {});
    const body = h('div', {});
    const users = await get('/users');
    const who = select('user', [{ value: '', label: 'Everyone' }, ...users.map((u) => ({ value: u.id, label: u.name }))], '', { 'aria-label': 'Filter by person', 'data-testid': 'logins-user' });
    const result = select('result', [{ value: '', label: 'All events' }, { value: 'ok', label: 'Signed in' }, { value: 'failed', label: 'Failed or refused' }, { value: 'locked', label: 'Locked out' }, { value: 'logout', label: 'Signed out' }], '', { 'aria-label': 'Filter by result', 'data-testid': 'logins-result' });
    const search = h('input', { class: 'input', type: 'search', placeholder: 'Search email or IP address…', 'aria-label': 'Search sign-ins', 'data-testid': 'logins-search' });
    const qs = () => new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
    who.addEventListener('change', () => { f.user = who.value; loadLogins(); });
    result.addEventListener('change', () => { f.result = result.value; loadLogins(); });
    let timer;
    search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { f.q = search.value.trim(); loadLogins(); }, 250); });

    el.append(
      h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Security'), h('div', { class: 'muted small' }, 'Sign-ins, failed attempts and locked accounts.'))),
      summary,
      h('h2', { class: 'rec-sub' }, 'Login history'),
      h('div', { class: 'toolbar' }, h('div', { class: 'search' }, icon('search'), search), who, result,
        exportButton((fmt) => `/api/security/logins/export?format=${fmt}&${qs()}`, { testid: 'logins-export', formats: ['xlsx', 'csv'] })),
      body);

    async function loadSummary() {
      const s = await get('/security/summary');
      const warnings = [
        ...s.locked.map((u) => h('div', { class: 'banner banner-accent', 'data-testid': 'locked-warning' }, icon('lock'),
          h('span', { class: 'grow' }, h('b', {}, u.name), ` is locked out after too many wrong passwords (until ${fmtDateTime(u.locked_until)}).`),
          h('button', {
            class: 'btn btn-sm btn-primary', type: 'button',
            onclick: async () => { try { await post(`/users/${u.id}/unlock`); toast(`${u.name} can sign in again`, { type: 'success' }); } catch (err) { toastError(err); } loadSummary(); },
          }, 'Unlock'))),
        s.adminsWithout2fa.length ? h('div', { class: 'banner banner-brand', 'data-testid': 'no2fa-warning' }, icon('shield'),
          h('span', { class: 'grow' }, `Admins without two-step sign-in: ${s.adminsWithout2fa.map((u) => u.name).join(', ')}. Admin accounts control everything; turn it on in Settings.`)) : null,
      ];
      summary.replaceChildren(
        h('div', { class: 'rec-stats' },
          statTile({ label: 'Sign-ins, last 24 h', value: s.signins24h, testid: 'sec-signins' }),
          statTile({ label: 'Failed attempts, last 24 h', value: s.failed24h, testid: 'sec-failed', onClick: () => { result.value = 'failed'; f.result = 'failed'; loadLogins(); } }),
          statTile({ label: 'Locked accounts', value: s.locked.length, testid: 'sec-locked' }),
          statTile({ label: 'Signed in now', value: `${s.signedInPeople} people`, testid: 'sec-signed-in' })),
        ...warnings,
        h('p', { class: 'muted small', 'data-testid': 'super-admins' }, icon('shield'), ` Super Admin${s.superAdmins.length === 1 ? '' : 's'}: ${s.superAdmins.map((u) => u.name).join(', ')}. `,
          state.me.superAdmin ? 'You can give or remove Super Admin on the People page.' : 'Only they can add or change admins.'));
    }

    async function loadLogins() {
      body.replaceChildren(loading());
      const rows = await get(`/security/logins?${qs()}`);
      if (!rows.length) { body.replaceChildren(h('div', { class: 'card' }, emptyState({ iconName: 'shield', title: 'No sign-ins match', text: 'Try another person or filter.' }))); return; }
      const tbody = h('tbody', {});
      const more = h('button', { class: 'btn btn-outline', type: 'button', 'data-testid': 'logins-more' }, 'Show older');
      const add = (list) => tbody.append(...list.map((r) => h('tr', { 'data-testid': 'login-row', 'data-ok': String(r.ok) },
        h('td', { 'data-label': 'When' }, fmtDateTime(r.at)),
        h('td', { class: 'rec-name' }, h('b', {}, r.user?.name ?? '—'), r.email ? h('div', { class: 'muted small' }, r.email) : null),
        h('td', { 'data-label': 'Result' }, h('span', { class: r.ok ? 'chip chip-brand' : 'chip chip-accent' }, r.result), r.reason ? h('div', { class: 'muted small' }, r.reason) : null),
        h('td', { 'data-label': 'Device' }, r.device),
        h('td', { 'data-label': 'IP address' }, h('code', {}, r.ip ?? '—')))));
      add(rows);
      let last = rows[rows.length - 1].id;
      more.hidden = rows.length < 100;
      more.onclick = async () => {
        more.disabled = true;
        const next = await get(`/security/logins?${qs()}&before=${last}`);
        add(next);
        if (next.length) last = next[next.length - 1].id;
        more.hidden = next.length < 100;
        more.disabled = false;
      };
      body.replaceChildren(h('div', { class: 'card table-wrap cards' }, h('table', { class: 'table', 'data-testid': 'logins-table' },
        h('thead', {}, h('tr', {}, ['When', 'Person', 'Result', 'Device', 'IP address'].map((x) => h('th', { scope: 'col' }, x)))), tbody)),
      h('div', { class: 'form-actions' }, more));
    }
    await Promise.all([loadSummary(), loadLogins()]);
  },
};
