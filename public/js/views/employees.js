// Employees: list with search and filters, profile with equipment, checklists, documents and history.
import { h, icon, timeAgo } from '../dom.js';
import { get, post, patch, del } from '../api.js';
import { isAdmin, store } from '../state.js';
import { confirmDialog, toast, toastError } from '../ui.js';
import { loading, emptyState } from '../components.js';
import { pageModal, details, select, input, datalistInput, labelled, formDialog, exportButton, readBase64, fmtDate, statTile } from '../records.js';
import { openAsset } from './assets.js';

const STATUS_LABEL = { active: 'Active', probation: 'Probation', on_leave: 'On leave', resigned: 'Resigned', terminated: 'Terminated' };
const statusChip = (s) => h('span', { class: `chip rec-status st-${s}` }, STATUS_LABEL[s] ?? s);

export default {
  title: 'Employees',
  async render(el) {
    const admin = isAdmin();
    let meta = await get('/employees/meta');
    const saved = store.get('empFilters', {});
    const f = { q: '', status: 'current', department: '', ...saved };
    const stats = h('div', { class: 'rec-stats' });
    const body = h('div', {});
    const search = h('input', { class: 'input', type: 'search', placeholder: 'Search name, ID, phone, designation…', value: f.q, 'aria-label': 'Search employees', 'data-testid': 'emp-search' });
    const statusSel = select('status', [{ value: 'current', label: 'Current staff' }, { value: '', label: 'Everyone' }, ...meta.statuses, { value: 'left', label: 'Left the company' }], f.status, { 'aria-label': 'Filter by status', 'data-testid': 'emp-status' });
    const deptSel = select('department', [{ value: '', label: 'All departments' }, ...meta.departments.map((d) => ({ value: d, label: d }))], f.department, { 'aria-label': 'Filter by department' });
    const qs = () => new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
    let timer;
    search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { f.q = search.value.trim(); load(); }, 200); });
    statusSel.addEventListener('change', () => { f.status = statusSel.value; load(); });
    deptSel.addEventListener('change', () => { f.department = deptSel.value; load(); });

    el.append(
      h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Employees'), h('div', { class: 'muted small' }, 'Profiles, equipment, onboarding and offboarding.')),
        admin ? h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'emp-add', onclick: () => editEmployee(null, meta, async (d) => { await reload(); openEmployee(d.employee.id, reload); }) }, icon('plus'), 'Add employee') : null),
      stats,
      h('div', { class: 'toolbar' }, h('div', { class: 'search' }, icon('search'), search), statusSel, deptSel, exportButton((fmt) => `/api/employees/export?format=${fmt}&${qs()}`, { testid: 'emp-export' })),
      body);

    async function reload() { meta = await get('/employees/meta'); await load(); }
    async function load() {
      store.set('empFilters', { status: f.status, department: f.department });
      body.replaceChildren(loading());
      const rows = await get(`/employees?${qs()}`);
      const c = meta.counts;
      const current = (c.active ?? 0) + (c.probation ?? 0) + (c.on_leave ?? 0);
      stats.replaceChildren(
        statTile({ label: 'Current staff', value: current, testid: 'emp-stat-current' }),
        statTile({ label: 'On probation', value: c.probation ?? 0 }),
        statTile({ label: 'On leave', value: c.on_leave ?? 0 }),
        statTile({ label: 'Left', value: (c.resigned ?? 0) + (c.terminated ?? 0) }));
      if (!rows.length) {
        body.replaceChildren(h('div', { class: 'card' }, emptyState({
          iconName: 'idcard', title: f.q || f.department || f.status !== 'current' ? 'No one matches' : 'No employees yet',
          text: f.q || f.department ? 'Try another search or filter.' : admin ? 'Add your team to track their equipment, documents and onboarding.' : 'An admin adds employees.',
          action: admin && !f.q ? { label: 'Add employee', onClick: () => editEmployee(null, meta, reload) } : undefined,
        })));
        return;
      }
      body.replaceChildren(h('div', { class: 'card table-wrap cards' }, h('table', { class: 'table rec-table', 'data-testid': 'emp-table' },
        h('thead', {}, h('tr', {}, ['ID', 'Name', 'Department', 'Designation', 'Status', 'Joined', 'Assets'].map((x) => h('th', { scope: 'col' }, x)))),
        h('tbody', {}, rows.map((e) => h('tr', {
          class: 'rec-row', tabindex: 0, 'data-testid': 'emp-row', 'data-emp': e.emp_code,
          onclick: () => openEmployee(e.id, reload), onkeydown: (ev) => { if (ev.key === 'Enter') openEmployee(e.id, reload); },
        },
        h('td', { 'data-label': 'ID' }, h('code', {}, e.emp_code)),
        h('td', { class: 'rec-name' }, h('b', {}, e.name), e.email ? h('div', { class: 'muted small' }, e.email) : null),
        h('td', { 'data-label': 'Department' }, e.department || '—'),
        h('td', { 'data-label': 'Designation' }, e.designation || '—'),
        h('td', { 'data-label': 'Status' }, statusChip(e.status)),
        h('td', { 'data-label': 'Joined' }, fmtDate(e.joining_date)),
        h('td', { 'data-label': 'Assets' }, String(e.asset_count))))))));
    }
    await load();
  },
};

function editEmployee(current, meta, onDone) {
  const e = current ?? {};
  const logins = [...(e.user_id ? [{ id: e.user_id, name: e.user_name, email: e.user_email }] : []), ...meta.logins];
  return formDialog({
    title: current ? `Edit ${e.name}` : 'Add employee', label: 'emp-editor', submitLabel: current ? 'Save' : 'Add employee',
    fields: [
      labelled('Full name', input('name', e.name, { required: true, maxlength: 100, autofocus: true })),
      labelled('Employee ID', input('emp_code', e.emp_code, { maxlength: 30, placeholder: meta.nextCode }), current ? null : `Leave empty to use ${meta.nextCode}`),
      labelled('Department', datalistInput('department', e.department, meta.departments, { maxlength: 80 })),
      labelled('Designation', datalistInput('designation', e.designation, meta.designations, { maxlength: 80, placeholder: 'e.g. Accountant' })),
      labelled('Employment status', select('status', meta.statuses, e.status ?? 'active')),
      labelled('Joining date', input('joining_date', e.joining_date, { type: 'date' })),
      labelled('Email', input('email', e.email, { type: 'email', maxlength: 120 })),
      labelled('Phone', input('phone', e.phone, { type: 'tel', maxlength: 40 })),
      current ? labelled('Leaving date', input('leaving_date', e.leaving_date, { type: 'date' }), 'Filled in automatically when the status changes to Resigned or Terminated.') : null,
      labelled('Emergency contact', input('emergency_contact', e.emergency_contact, { maxlength: 160, placeholder: 'Name and phone' })),
      labelled('Opsly login', select('user_id', [{ value: '', label: 'No login (most employees)' }, ...logins.map((u) => ({ value: u.id, label: `${u.name} · ${u.email}` }))], e.user_id ?? ''), 'Linked people see their own profile and equipment.'),
      h('div', { class: 'full' }, labelled('Address', h('textarea', { class: 'textarea', name: 'address', rows: 2, maxlength: 2000 }, e.address ?? ''))),
      h('div', { class: 'full' }, labelled('Notes', h('textarea', { class: 'textarea', name: 'notes', rows: 2, maxlength: 2000 }, e.notes ?? ''))),
    ],
    submit: async (v) => {
      const body = { ...v, user_id: v.user_id ? Number(v.user_id) : null };
      const r = current ? await patch(`/employees/${e.id}`, { ...body, version: e.version }) : await post('/employees', body);
      toast(current ? 'Saved' : `${r.employee.name} added as ${r.employee.emp_code}`, { type: 'success' });
      return r;
    },
  }).then((r) => { if (r) onDone?.(r); return r; });
}

export async function openEmployee(id, onChange) {
  const admin = isAdmin();
  let d;
  try { d = await get(`/employees/${id}`); } catch (err) { toastError(err); return; }
  let tab = 'profile';
  const content = h('div', { class: 'rec-detail', 'data-testid': 'emp-detail' });
  const m = pageModal({ title: d.employee.name, label: 'employee', body: content });
  m.el.classList.add('modal-wide');
  const refresh = async (data) => { d = data ?? await get(`/employees/${id}`); draw(); onChange?.(); };

  function draw() {
    const e = d.employee;
    const open = d.checklist.filter((c) => !c.done_at).length;
    const tabs = h('div', { class: 'tabs', role: 'tablist' }, [['profile', 'Profile'], ['assets', `Equipment (${d.assets.length})`], ['checklist', `Checklists${open ? ` (${open} open)` : ''}`], ['files', `Documents (${d.files.length})`], ['history', 'History']]
      .map(([k, l]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(tab === k), 'data-tab': k, onclick: () => { tab = k; draw(); } }, l)));
    const head = h('div', { class: 'rec-head' }, h('code', {}, e.emp_code), statusChip(e.status), e.designation ? h('span', { class: 'muted' }, `${e.designation}${e.department ? ` · ${e.department}` : ''}`) : null);
    content.replaceChildren(head, tabs, ({ profile, assets, checklist, files, history })[tab]());
    if (!m.el.contains(document.activeElement)) tabs.querySelector('[aria-selected="true"]')?.focus();
  }

  const profile = () => {
    const e = d.employee;
    return h('div', {},
      details([
        ['Employee ID', e.emp_code], ['Department', e.department], ['Designation', e.designation], ['Status', STATUS_LABEL[e.status]],
        ['Joining date', fmtDate(e.joining_date)], e.leaving_date ? ['Leaving date', fmtDate(e.leaving_date)] : null,
        ['Email', e.email ? h('a', { href: `mailto:${e.email}` }, e.email) : ''], ['Phone', e.phone ? h('a', { href: `tel:${e.phone.replace(/[^0-9+]/g, '')}` }, e.phone) : ''],
        ['Emergency contact', e.emergency_contact], ['Address', e.address], ['Opsly login', e.user_email ?? 'none'], ['Notes', e.notes],
      ]),
      admin ? h('div', { class: 'form-actions' },
        h('button', {
          class: 'btn btn-ghost', type: 'button', 'data-testid': 'emp-delete',
          onclick: async () => {
            const ok = await confirmDialog({ title: `Remove ${e.name}?`, message: 'The profile moves to the removed list and can be restored. Their history and equipment records are kept.', confirmLabel: 'Remove', danger: true });
            if (!ok) return;
            try { await del(`/employees/${e.id}`); toast(`${e.name} removed`, { type: 'success', action: { label: 'Undo', onClick: async () => { await post(`/employees/${e.id}/restore`); onChange?.(); } } }); m.close(); onChange?.(); } catch (err) { toastError(err); }
          },
        }, icon('trash'), 'Remove'),
        h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'emp-edit', onclick: async () => { const meta = await get('/employees/meta'); const r = await editEmployee(e, meta); if (r) refresh(r); } }, icon('settings'), 'Edit')) : null);
  };

  const assets = () => h('div', {},
    d.assets.length ? h('ul', { class: 'rec-list', 'data-testid': 'emp-assets' }, d.assets.map((a) => h('li', {},
      h('button', { class: 'link-like', type: 'button', onclick: () => openAsset(a.id, () => refresh()) }, h('code', {}, a.asset_tag), ` ${a.name}`),
      h('span', { class: 'muted small' }, [a.serial_number && `S/N ${a.serial_number}`, a.assigned_on && `since ${fmtDate(a.assigned_on)}`].filter(Boolean).join(' · ')))))
      : h('p', { class: 'muted' }, 'No equipment with this person.'),
    d.assetHistory.length ? [h('h3', { class: 'rec-sub' }, 'Handover history'), h('ul', { class: 'rec-list' }, d.assetHistory.map((g) => h('li', {},
      h('span', {}, h('code', {}, g.asset_tag), ` ${g.asset_name}`), h('span', { class: 'muted small' }, `${fmtDate(g.assigned_on)} → ${g.returned_on ? fmtDate(g.returned_on) : 'still with them'}`))))] : null);

  const checklist = () => {
    const group = (kind, title) => {
      const items = d.checklist.filter((c) => c.kind === kind);
      if (!items.length && kind === 'offboarding' && !['resigned', 'terminated'].includes(d.employee.status)) return null;
      const add = h('input', { class: 'input', placeholder: 'Add a step…', maxlength: 160, 'aria-label': `Add ${kind} step` });
      return h('section', { class: 'rec-check', 'data-kind': kind },
        h('h3', { class: 'rec-sub' }, title, h('span', { class: 'muted small' }, ` ${items.filter((c) => c.done_at).length} of ${items.length} done`)),
        h('ul', { class: 'checklist' }, items.map((c) => h('li', {},
          h('label', { class: 'check-row' }, h('input', {
            type: 'checkbox', checked: Boolean(c.done_at), 'data-step': c.label,
            onchange: async (ev) => { try { refresh(await patch(`/employees/${d.employee.id}/checklist/${c.id}`, { done: ev.target.checked })); } catch (err) { toastError(err); } },
          }), h('span', {}, c.label)),
          c.done_at ? h('span', { class: 'muted small' }, `${c.done_by_name ?? ''} · ${timeAgo(c.done_at)}`) : null))),
        h('form', { class: 'inline-add', onsubmit: async (ev) => { ev.preventDefault(); if (!add.value.trim()) return; try { refresh(await post(`/employees/${d.employee.id}/checklist`, { kind, label: add.value })); } catch (err) { toastError(err); } } },
          add, h('button', { class: 'btn btn-outline btn-sm', type: 'submit' }, icon('plus'), 'Add')));
    };
    return h('div', {}, group('onboarding', 'Onboarding'), group('offboarding', 'Offboarding'));
  };

  const files = () => {
    const picker = h('input', { type: 'file', class: 'sr-only', 'data-testid': 'emp-file-input', accept: '.pdf,.jpg,.jpeg,.png,.webp,.doc,.docx,.xls,.xlsx,.txt' });
    const label = h('input', { class: 'input', placeholder: 'What is it? e.g. CNIC copy, contract', maxlength: 80, 'aria-label': 'Document label' });
    picker.addEventListener('change', async () => {
      const file = picker.files[0]; if (!file) return;
      try { refresh(await post(`/employees/${d.employee.id}/files`, { filename: file.name, data: await readBase64(file), label: label.value })); toast('Document added', { type: 'success' }); } catch (err) { toastError(err); }
      picker.value = '';
    });
    return h('div', {},
      d.files.length ? h('ul', { class: 'rec-list', 'data-testid': 'emp-files' }, d.files.map((x) => h('li', {},
        h('a', { href: `/api/employee-files/${x.id}`, download: x.filename }, icon('file'), ` ${x.label || x.filename}`),
        h('span', { class: 'muted small' }, `${x.label ? `${x.filename} · ` : ''}${Math.max(1, Math.round(x.size / 1024))} KB · ${timeAgo(x.created_at)}`),
        admin ? h('button', { class: 'btn btn-ghost btn-sm', type: 'button', 'aria-label': `Remove ${x.filename}`, onclick: async () => { if (await confirmDialog({ title: 'Remove this document?', message: x.filename, confirmLabel: 'Remove', danger: true })) refresh(await del(`/employee-files/${x.id}`)); } }, icon('x')) : null)))
        : h('p', { class: 'muted' }, 'No documents yet.'),
      admin ? h('div', { class: 'inline-add' }, label, picker, h('button', { class: 'btn btn-outline', type: 'button', onclick: () => picker.click() }, icon('upload'), 'Add document')) : null,
      h('p', { class: 'muted small' }, 'PDF, images, Word or Excel, up to 10 MB.'));
  };

  const LABEL = { created: 'Profile created', updated: 'Changed', deleted: 'Removed', restored: 'Restored', checklist_done: 'Step done', checklist_undone: 'Step reopened', checklist_added: 'Step added', file_added: 'Document added', file_removed: 'Document removed' };
  const history = () => h('ul', { class: 'rec-list', 'data-testid': 'emp-history' }, d.history.map((x) => h('li', {},
    h('span', {}, h('b', {}, LABEL[x.action] ?? x.action), ' ', h('span', { class: 'muted' }, describe(x.changes))),
    h('span', { class: 'muted small' }, `${x.user_name ?? 'system'} · ${timeAgo(x.created_at)}`))));
  draw();
}

function describe(c = {}) {
  if (c.label) return c.label;
  if (c.file) return c.file;
  return Object.entries(c).filter(([, v]) => v && typeof v === 'object' && 'to' in v).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v.from ?? '—'} → ${v.to ?? '—'}`).join(', ');
}

