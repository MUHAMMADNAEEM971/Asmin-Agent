// Office: requests (everyone), supplies and vendors (admins and managers), bills (people with Expenses
// access) and announcements (admins and managers post; everyone reads them on Home).
import { h, icon, localDateStr, timeAgo, PRIORITY_LABEL } from '../dom.js';
import { get, post, patch, del } from '../api.js';
import { state, isManager, store } from '../state.js';
import { confirmDialog, toast, toastError } from '../ui.js';
import { loading, emptyState } from '../components.js';
import { canSeeExpenses } from '../shell.js';
import { readBase64, shrinkImage } from './expenses.js';
import { pageModal, details, select, input, datalistInput, labelled, formDialog, exportButton, fmtDate, fmtRs, statTile } from '../records.js';

const BILL_KIND = { electricity: 'Electricity', gas: 'Gas', water: 'Water', internet: 'Internet', phone: 'Phone', rent: 'Rent', maintenance: 'Building maintenance', other: 'Other' };
const PRIORITIES = ['low', 'medium', 'high', 'urgent'].map((p) => ({ value: p, label: PRIORITY_LABEL[p] }));
const reqChip = (s, label) => h('span', { class: `chip rec-status rq-${s}` }, label);
const textarea = (name, value, rows = 3, attrs = {}) => h('textarea', { class: 'textarea', name, rows, maxlength: 4000, ...attrs }, value ?? '');

export default {
  title: 'Office',
  async render(el) {
    const staff = isManager();
    const money = canSeeExpenses();
    const TABS = [['requests', 'Requests'], staff && ['supplies', 'Supplies'], money && ['bills', 'Bills'], staff && ['vendors', 'Vendors'], staff && ['announcements', 'Announcements']].filter(Boolean);
    let tab = store.get('officeTab', 'requests');
    if (!TABS.some(([k]) => k === tab)) tab = 'requests';
    const body = h('div', {});
    const tabs = h('div', { class: 'tabs', role: 'tablist' });
    const drawTabs = () => tabs.replaceChildren(...TABS.map(([k, l]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(tab === k), 'data-tab': k, onclick: () => { tab = k; store.set('officeTab', k); drawTabs(); show(); } }, l)));
    el.append(h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Office'), h('div', { class: 'muted small' }, staff ? 'Requests, supplies, bills, vendors and notices.' : 'Report a problem or ask for something, and follow it here.'))), tabs, body);
    const show = async () => {
      body.replaceChildren(loading());
      try { await ({ requests, supplies, bills, vendors, announcements })[tab](body); } catch (err) { body.replaceChildren(h('p', { class: 'field-error' }, err.message)); }
    };
    drawTabs();
    await show();
  },
};

// ---------- requests ----------
async function requests(box) {
  const meta = await get('/office/meta');
  const kindLabel = Object.fromEntries(meta.kinds.map((k) => [k.value, k.label]));
  const statusLabel = Object.fromEntries(meta.statuses.map((k) => [k.value, k.label.split(' (')[0]]));
  const f = { status: 'active', kind: '', q: '' };
  const list = h('div', {});
  const statusSel = select('status', [{ value: 'active', label: 'Open and in progress' }, { value: 'done', label: 'Done' }, { value: 'rejected', label: 'Rejected' }, { value: 'all', label: 'All' }], f.status, { 'aria-label': 'Filter by status', 'data-testid': 'req-status' });
  const kindSel = select('kind', [{ value: '', label: 'All types' }, ...meta.kinds], '', { 'aria-label': 'Filter by type' });
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Search requests…', 'aria-label': 'Search requests' });
  let timer;
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { f.q = search.value.trim(); load(); }, 200); });
  statusSel.addEventListener('change', () => { f.status = statusSel.value; load(); });
  kindSel.addEventListener('change', () => { f.kind = kindSel.value; load(); });
  const c = meta.counts;
  box.replaceChildren(
    h('div', { class: 'rec-stats' },
      statTile({ label: 'Open', value: c.open ?? 0, testid: 'req-open' }),
      statTile({ label: 'In progress', value: c.in_progress ?? 0 }),
      statTile({ label: 'Waiting', value: c.waiting ?? 0 }),
      statTile({ label: 'Done', value: c.done ?? 0 })),
    h('div', { class: 'toolbar' }, h('div', { class: 'search' }, icon('search'), search), statusSel, kindSel,
      meta.canHandle ? exportButton((fmt) => `/api/office/requests/export?format=${fmt}&status=${f.status}`, { testid: 'req-export', formats: ['xlsx', 'csv'] }) : null,
      h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'req-new', onclick: () => newRequest(meta, load) }, icon('plus'), 'New request')),
    list);
  async function load() {
    list.replaceChildren(loading());
    const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
    const rows = await get(`/office/requests?${qs}`);
    if (!rows.length) {
      list.replaceChildren(h('div', { class: 'card' }, emptyState({ iconName: 'building', title: f.status === 'active' ? 'Nothing open' : 'No requests match', text: 'Broken chair, no internet, AC not cooling, need a new mouse? Report it here and follow it to the end.', action: { label: 'New request', onClick: () => newRequest(meta, load) } })));
      return;
    }
    list.replaceChildren(h('div', { class: 'card table-wrap cards' }, h('table', { class: 'table rec-table', 'data-testid': 'req-table' },
      h('thead', {}, h('tr', {}, ['No.', 'Request', 'Priority', 'Status', 'Raised by', 'Assigned'].map((x) => h('th', { scope: 'col' }, x)))),
      h('tbody', {}, rows.map((r) => h('tr', { class: 'rec-row', tabindex: 0, 'data-testid': 'req-row', onclick: () => openRequest(r.id, meta, load), onkeydown: (e) => { if (e.key === 'Enter') openRequest(r.id, meta, load); } },
        h('td', { 'data-label': 'No.' }, h('code', {}, `#${r.id}`)),
        h('td', { class: 'rec-name' }, h('b', {}, r.title), h('div', { class: 'muted small' }, [kindLabel[r.kind], r.location].filter(Boolean).join(' · '))),
        h('td', { 'data-label': 'Priority' }, h('span', { class: `chip prio-${r.priority}` }, PRIORITY_LABEL[r.priority])),
        h('td', { 'data-label': 'Status' }, reqChip(r.status, statusLabel[r.status])),
        h('td', { 'data-label': 'Raised by' }, r.requested_by_name, h('div', { class: 'muted small' }, timeAgo(r.created_at))),
        h('td', { 'data-label': 'Assigned' }, r.assignee_name ?? '—')))))));
  }
  await load();
}

function newRequest(meta, onDone) {
  return formDialog({
    title: 'New request', label: 'req-editor', submitLabel: 'Send request',
    fields: [
      h('div', { class: 'full' }, labelled('What is wrong or what do you need?', input('title', '', { required: true, maxlength: 160, autofocus: true, placeholder: 'e.g. AC in meeting room not cooling' }))),
      labelled('Type', select('kind', meta.kinds, 'maintenance')),
      labelled('Priority', select('priority', PRIORITIES, 'medium')),
      labelled('Where', datalistInput('location', '', meta.locations, { maxlength: 100, placeholder: 'e.g. 2nd floor, room 4' })),
      labelled('Needed by (optional)', input('due_date', '', { type: 'date' })),
      meta.canHandle ? labelled('Assign to', select('assignee_id', [{ value: '', label: 'No one yet' }, ...meta.people.map((p) => ({ value: p.id, label: p.name }))], '')) : null,
      labelled('Estimated cost, Rs (optional)', input('est_cost', '', { inputmode: 'decimal' })),
      h('div', { class: 'full' }, labelled('Details', textarea('description', ''))),
    ],
    submit: async (v) => {
      const r = await post('/office/requests', { ...v, assignee_id: v.assignee_id ? Number(v.assignee_id) : null });
      toast(`Request #${r.request.id} sent. You will be told when it changes.`, { type: 'success' });
      return r;
    },
  }).then((r) => { if (r) onDone(); });
}

async function openRequest(id, meta, onChange) {
  let d;
  try { d = await get(`/office/requests/${id}`); } catch (err) { toastError(err); return; }
  const kindLabel = Object.fromEntries(meta.kinds.map((k) => [k.value, k.label]));
  const statusLabel = Object.fromEntries(meta.statuses.map((k) => [k.value, k.label.split(' (')[0]]));
  const content = h('div', { class: 'rec-detail', 'data-testid': 'req-detail' });
  const m = pageModal({ title: `#${d.request.id} ${d.request.title}`, label: 'request', body: content });
  m.el.classList.add('modal-wide');
  const refresh = (x) => { d = x; draw(); onChange?.(); };
  const HLABEL = { created: 'Raised', status: 'Status changed', updated: 'Changed', comment: 'Comment', deleted: 'Removed', restored: 'Restored' };
  function draw() {
    const r = d.request;
    const canWork = meta.canHandle || r.assignee_id === state.me.id;
    const comment = h('textarea', { class: 'textarea', rows: 2, maxlength: 2000, 'aria-label': 'Add a comment', placeholder: 'Add a comment or update…', 'data-testid': 'req-comment' });
    content.replaceChildren(
      h('div', { class: 'rec-head' }, reqChip(r.status, statusLabel[r.status]), h('span', { class: `chip prio-${r.priority}` }, PRIORITY_LABEL[r.priority]), h('span', { class: 'muted' }, kindLabel[r.kind])),
      canWork ? h('div', { class: 'rec-actions' },
        r.status === 'open' ? h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'req-start', onclick: () => setStatus('in_progress') }, icon('clock'), 'Start work') : null,
        ['open', 'in_progress'].includes(r.status) ? h('button', { class: 'btn btn-outline', type: 'button', onclick: () => setStatus('waiting') }, icon('hourglass'), 'Waiting') : null,
        ['open', 'in_progress', 'waiting'].includes(r.status) ? h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'req-done', onclick: () => finish('done') }, icon('check'), 'Mark done') : null,
        ['open', 'in_progress', 'waiting'].includes(r.status) && meta.canHandle ? h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => finish('rejected') }, icon('x'), 'Reject') : null,
        ['done', 'rejected'].includes(r.status) ? h('button', { class: 'btn btn-outline', type: 'button', onclick: () => setStatus('open') }, icon('undo'), 'Reopen') : null,
        meta.canHandle ? h('button', { class: 'btn btn-outline', type: 'button', 'data-testid': 'req-edit', onclick: edit }, icon('settings'), 'Details') : null) : null,
      details([
        ['Raised by', `${r.requested_by_name} · ${new Date(r.created_at).toLocaleString()}`], ['Where', r.location], ['Assigned to', r.assignee_name ?? 'No one yet'],
        ['Vendor', r.vendor_name], ['Needed by', fmtDate(r.due_date)], ['Estimated cost', fmtRs(r.est_cost)], ['Actual cost', fmtRs(r.actual_cost)],
        ['Details', r.description], r.resolution ? ['Resolution', r.resolution] : null,
      ]),
      h('h3', { class: 'rec-sub' }, 'Updates'),
      h('ul', { class: 'rec-list', 'data-testid': 'req-history' }, d.history.map((x) => h('li', {},
        h('span', {}, h('b', {}, HLABEL[x.action] ?? x.action), ' ', h('span', { class: x.action === 'comment' ? '' : 'muted' },
          x.action === 'comment' ? x.changes.text : x.changes.status ? `${statusLabel[x.changes.status.from]} → ${statusLabel[x.changes.status.to]}` : '')),
        h('span', { class: 'muted small' }, `${x.user_name ?? 'System'} · ${timeAgo(x.created_at)}`)))),
      h('form', { class: 'inline-add', onsubmit: async (e) => { e.preventDefault(); if (!comment.value.trim()) return; try { refresh(await post(`/office/requests/${r.id}/comments`, { text: comment.value })); } catch (err) { toastError(err); } } },
        comment, h('button', { class: 'btn btn-outline', type: 'submit' }, icon('comment'), 'Post')));
  }
  async function setStatus(status) { try { refresh(await patch(`/office/requests/${d.request.id}`, { version: d.request.version, status })); toast(`#${d.request.id}: ${statusLabel[status]}`, { type: 'success' }); } catch (err) { toastError(err); } }
  async function finish(status) {
    const r = await formDialog({
      title: status === 'done' ? 'Mark done' : 'Reject request', label: 'req-finish', submitLabel: status === 'done' ? 'Mark done' : 'Reject', wide: false,
      fields: [labelled(status === 'done' ? 'What was done?' : 'Why is it rejected?', textarea('resolution', '', 3, { required: status === 'rejected' })),
        status === 'done' ? labelled('Actual cost, Rs (optional)', input('actual_cost', d.request.actual_cost ?? '', { inputmode: 'decimal' })) : null],
      submit: (v) => patch(`/office/requests/${d.request.id}`, { version: d.request.version, status, ...v }),
    });
    if (r) refresh(r);
  }
  async function edit() {
    const r = d.request;
    const x = await formDialog({
      title: `Edit #${r.id}`, label: 'req-edit-form',
      fields: [
        h('div', { class: 'full' }, labelled('Title', input('title', r.title, { maxlength: 160 }))),
        labelled('Type', select('kind', meta.kinds, r.kind)), labelled('Priority', select('priority', PRIORITIES, r.priority)),
        labelled('Assign to', select('assignee_id', [{ value: '', label: 'No one yet' }, ...meta.people.map((p) => ({ value: p.id, label: p.name }))], r.assignee_id ?? '')),
        labelled('Vendor', select('vendor_id', [{ value: '', label: 'None' }, ...meta.vendors.map((v) => ({ value: v.id, label: v.name }))], r.vendor_id ?? '')),
        labelled('Where', input('location', r.location, { maxlength: 100 })), labelled('Needed by', input('due_date', r.due_date, { type: 'date' })),
        labelled('Estimated cost, Rs', input('est_cost', r.est_cost ?? '', { inputmode: 'decimal' })), labelled('Actual cost, Rs', input('actual_cost', r.actual_cost ?? '', { inputmode: 'decimal' })),
        h('div', { class: 'full' }, labelled('Details', textarea('description', r.description))),
      ],
      submit: (v) => patch(`/office/requests/${r.id}`, { ...v, assignee_id: v.assignee_id ? Number(v.assignee_id) : null, vendor_id: v.vendor_id ? Number(v.vendor_id) : null, version: r.version }),
    });
    if (x) refresh(x);
  }
  draw();
}

// ---------- supplies ----------
async function supplies(box) {
  const vendorsList = await get('/vendors');
  const f = { q: '', low: '' };
  const list = h('div', {});
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Search supplies…', 'aria-label': 'Search supplies' });
  const lowOnly = h('label', { class: 'switch-row small' }, h('input', { type: 'checkbox', 'data-testid': 'sup-low', onchange: (e) => { f.low = e.target.checked ? '1' : ''; load(); } }), 'Only low stock');
  let timer;
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { f.q = search.value.trim(); load(); }, 200); });
  box.replaceChildren(
    h('div', { class: 'toolbar' }, h('div', { class: 'search' }, icon('search'), search), lowOnly,
      exportButton((fmt) => `/api/supplies/export?format=${fmt}`, { testid: 'sup-export', formats: ['xlsx', 'csv'] }),
      h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'sup-add', onclick: () => editSupply(null, vendorsList, load) }, icon('plus'), 'Add item')),
    list);
  async function load() {
    list.replaceChildren(loading());
    const r = await get(`/supplies?${new URLSearchParams(Object.entries(f).filter(([, v]) => v))}`);
    if (!r.items.length) { list.replaceChildren(h('div', { class: 'card' }, emptyState({ iconName: 'layers', title: f.q || f.low ? 'Nothing matches' : 'No supplies yet', text: 'Track paper, toner, tea, cleaning items… Opsly warns you when something runs low.', action: f.q || f.low ? undefined : { label: 'Add item', onClick: () => editSupply(null, vendorsList, load) } }))); return; }
    list.replaceChildren(
      r.low ? h('div', { class: 'banner banner-accent', 'data-testid': 'sup-low-banner' }, icon('alert'), `${r.low} item${r.low === 1 ? ' is' : 's are'} at or below the reorder level.`) : null,
      h('div', { class: 'card table-wrap cards' }, h('table', { class: 'table rec-table', 'data-testid': 'sup-table' },
        h('thead', {}, h('tr', {}, ['Item', 'In stock', 'Reorder at', 'Location', 'Vendor', 'Last received'].map((x) => h('th', { scope: 'col' }, x)))),
        h('tbody', {}, r.items.map((s) => h('tr', { class: 'rec-row', tabindex: 0, 'data-testid': 'sup-row', onclick: () => openSupply(s.id, vendorsList, load), onkeydown: (e) => { if (e.key === 'Enter') openSupply(s.id, vendorsList, load); } },
          h('td', { class: 'rec-name' }, h('b', {}, s.name), s.category ? h('div', { class: 'muted small' }, s.category) : null),
          h('td', { 'data-label': 'In stock', class: s.low ? 'warn-text' : '' }, `${s.quantity} ${s.unit}`, s.low ? ' · low' : ''),
          h('td', { 'data-label': 'Reorder at' }, String(s.reorder_level)),
          h('td', { 'data-label': 'Location' }, s.location || '—'),
          h('td', { 'data-label': 'Vendor' }, s.vendor_name ?? '—'),
          h('td', { 'data-label': 'Last received' }, fmtDate(s.last_received))))))));
  }
  await load();
}
function editSupply(cur, vendorsList, onDone) {
  const s = cur ?? {};
  return formDialog({
    title: cur ? `Edit ${s.name}` : 'Add a supply item', label: 'sup-editor',
    fields: [
      labelled('Item', input('name', s.name, { required: true, maxlength: 100, autofocus: true, placeholder: 'e.g. A4 paper' })),
      labelled('Category', input('category', s.category, { maxlength: 60, placeholder: 'e.g. Stationery' })),
      cur ? null : labelled('In stock now', input('quantity', '0', { inputmode: 'numeric' })),
      labelled('Unit', input('unit', s.unit ?? 'pcs', { maxlength: 20, placeholder: 'pcs, box, ream, litre…' })),
      labelled('Reorder when at or below', input('reorder_level', s.reorder_level ?? '0', { inputmode: 'numeric' })),
      labelled('Location', input('location', s.location, { maxlength: 60, placeholder: 'e.g. Store room' })),
      labelled('Usual vendor', select('vendor_id', [{ value: '', label: 'None' }, ...vendorsList.map((v) => ({ value: v.id, label: v.name }))], s.vendor_id ?? '')),
      h('div', { class: 'full' }, labelled('Notes', textarea('notes', s.notes, 2))),
    ],
    submit: (v) => (cur ? patch(`/supplies/${s.id}`, { ...v, vendor_id: v.vendor_id ? Number(v.vendor_id) : null, version: s.version }) : post('/supplies', { ...v, vendor_id: v.vendor_id ? Number(v.vendor_id) : null })),
  }).then((r) => { if (r) { toast(cur ? 'Saved' : `${r.item.name} added`, { type: 'success' }); onDone?.(r); } return r; });
}
async function openSupply(id, vendorsList, onChange) {
  let d = await get(`/supplies/${id}`);
  const content = h('div', { class: 'rec-detail', 'data-testid': 'sup-detail' });
  const m = pageModal({ title: d.item.name, label: 'supply', body: content });
  m.el.classList.add('modal-wide');
  const refresh = (x) => { d = x; draw(); onChange?.(); };
  const KIND = { in: 'Received', out: 'Issued', adjust: 'Counted' };
  const moveDialog = (kind) => formDialog({
    title: `${KIND[kind]}: ${d.item.name}`, label: `sup-move-${kind}`, submitLabel: 'Save', wide: false,
    fields: [
      kind === 'adjust' ? labelled(`Counted on the shelf (now ${d.item.quantity} ${d.item.unit})`, input('count', '', { inputmode: 'numeric', autofocus: true }))
        : labelled(`How many ${d.item.unit}`, input('qty', '', { inputmode: 'numeric', autofocus: true })),
      kind === 'out' ? labelled('Given to (person or department)', input('issued_to', '', { maxlength: 100 })) : null,
      kind === 'in' ? labelled('Price per unit, Rs (optional)', input('unit_cost', '', { inputmode: 'decimal' })) : null,
      kind === 'in' ? labelled('Bought from', select('vendor_id', [{ value: '', label: 'Not recorded' }, ...vendorsList.map((v) => ({ value: v.id, label: v.name }))], d.item.vendor_id ?? '')) : null,
      labelled('Date', input('date', localDateStr(), { type: 'date' })),
      labelled(kind === 'adjust' ? 'Why is it different?' : 'Note (optional)', input('note', '', { maxlength: 300 })),
    ],
    submit: (v) => post(`/supplies/${d.item.id}/movements`, { ...v, kind, vendor_id: v.vendor_id ? Number(v.vendor_id) : null }),
  }).then((r) => { if (r) refresh(r); });
  function draw() {
    const s = d.item;
    content.replaceChildren(
      h('div', { class: 'rec-head' }, h('span', { class: `chip ${s.low ? 'chip-accent' : 'chip-brand'}`, 'data-testid': 'sup-qty' }, `${s.quantity} ${s.unit} in stock`), s.low ? h('span', { class: 'warn-text' }, 'Reorder now') : null),
      h('div', { class: 'rec-actions' },
        h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'sup-in', onclick: () => moveDialog('in') }, icon('arrowDown'), 'Received'),
        h('button', { class: 'btn btn-outline', type: 'button', 'data-testid': 'sup-out', onclick: () => moveDialog('out') }, icon('arrowUp'), 'Issued'),
        h('button', { class: 'btn btn-outline', type: 'button', onclick: () => moveDialog('adjust') }, icon('check'), 'Count'),
        h('button', { class: 'btn btn-ghost', type: 'button', onclick: async () => { const r = await editSupply(s, vendorsList); if (r) refresh(r); } }, icon('settings'), 'Edit'),
        h('button', {
          class: 'btn btn-ghost', type: 'button',
          onclick: async () => {
            if (!(await confirmDialog({ title: `Remove ${s.name}?`, message: 'It leaves the list; its history is kept and it can be restored.', confirmLabel: 'Remove', danger: true }))) return;
            try { await del(`/supplies/${s.id}`); toast(`${s.name} removed`, { type: 'success', action: { label: 'Undo', onClick: async () => { await post(`/supplies/${s.id}/restore`); onChange?.(); } } }); m.close(); onChange?.(); } catch (err) { toastError(err); }
          },
        }, icon('trash'), 'Remove')),
      details([['Category', s.category], ['Reorder at', `${s.reorder_level} ${s.unit}`], ['Location', s.location], ['Usual vendor', s.vendor_name], ['Notes', s.notes]]),
      h('h3', { class: 'rec-sub' }, 'Stock history'),
      d.movements.length ? h('ul', { class: 'rec-list', 'data-testid': 'sup-history' }, d.movements.map((x) => h('li', {},
        h('span', {}, h('b', {}, `${KIND[x.kind]} ${x.qty > 0 ? '+' : ''}${x.qty}`), h('span', { class: 'muted' }, ` → ${x.quantity_after} ${s.unit}`),
          x.issued_to ? ` · to ${x.issued_to}` : '', x.vendor_name ? ` · from ${x.vendor_name}` : '', x.unit_cost !== null ? ` · ${fmtRs(x.unit_cost)} each` : '', x.note ? h('span', { class: 'muted' }, ` · ${x.note}`) : null),
        h('span', { class: 'muted small' }, `${fmtDate(x.date)} · ${x.user_name ?? ''}`)))) : h('p', { class: 'muted' }, 'No stock changes yet.'));
  }
  draw();
}

// ---------- bills ----------
async function bills(box) {
  const today = localDateStr();
  const f = { status: '', kind: '' };
  const list = h('div', {});
  const stats = h('div', {});
  let vendorsList = [];
  try { vendorsList = isManager() ? await get('/vendors') : []; } catch { vendorsList = []; }
  const statusSel = select('status', [{ value: '', label: 'All bills' }, { value: 'unpaid', label: 'Unpaid' }, { value: 'overdue', label: 'Overdue' }, { value: 'due_soon', label: 'Due in 7 days' }, { value: 'paid', label: 'Paid' }], '', { 'aria-label': 'Filter bills', 'data-testid': 'bill-status' });
  const kindSel = select('kind', [{ value: '', label: 'All types' }, ...Object.entries(BILL_KIND).map(([value, label]) => ({ value, label }))], '', { 'aria-label': 'Filter by type' });
  statusSel.addEventListener('change', () => { f.status = statusSel.value; load(); });
  kindSel.addEventListener('change', () => { f.kind = kindSel.value; load(); });
  const addBtn = h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'bill-add', onclick: () => editBill(null, vendorsList, load) }, icon('plus'), 'Add bill');
  box.replaceChildren(stats, h('div', { class: 'toolbar' }, statusSel, kindSel, h('span', { class: 'grow' }),
    exportButton((fmt) => `/api/bills/export?format=${fmt}&today=${today}&${new URLSearchParams(Object.entries(f).filter(([, v]) => v))}`, { testid: 'bill-export', formats: ['xlsx', 'csv'] }), addBtn), list);
  async function load() {
    list.replaceChildren(loading());
    const r = await get(`/bills?today=${today}&${new URLSearchParams(Object.entries(f).filter(([, v]) => v))}`);
    addBtn.hidden = !r.canEdit;
    stats.replaceChildren(h('div', { class: 'rec-stats' },
      statTile({ label: 'Unpaid', value: fmtRs(r.totals.unpaid), testid: 'bill-unpaid' }),
      statTile({ label: 'Overdue', value: r.totals.overdueCount, testid: 'bill-overdue', onClick: () => { statusSel.value = 'overdue'; f.status = 'overdue'; load(); } }),
      statTile({ label: 'Due in 7 days', value: r.totals.dueSoonCount, onClick: () => { statusSel.value = 'due_soon'; f.status = 'due_soon'; load(); } }),
      statTile({ label: 'Paid this month', value: fmtRs(r.totals.paidThisMonth) })));
    if (!r.bills.length) { list.replaceChildren(h('div', { class: 'card' }, emptyState({ iconName: 'wallet', title: f.status || f.kind ? 'No bills match' : 'No bills yet', text: 'Add electricity, gas, water, internet and rent bills to see what is due and never miss a date.', action: r.canEdit && !f.status ? { label: 'Add bill', onClick: () => editBill(null, vendorsList, load) } : undefined }))); return; }
    list.replaceChildren(h('div', { class: 'card table-wrap cards' }, h('table', { class: 'table rec-table', 'data-testid': 'bill-table' },
      h('thead', {}, h('tr', {}, ['Bill', 'Month', 'Amount', 'Due', 'Status', ''].map((x) => h('th', { scope: 'col' }, x)))),
      h('tbody', {}, r.bills.map((b) => h('tr', { 'data-testid': 'bill-row', 'data-kind': b.kind },
        h('td', { class: 'rec-name' }, h('b', {}, BILL_KIND[b.kind]), h('div', { class: 'muted small' }, [b.vendor_name, b.account_no].filter(Boolean).join(' · '))),
        h('td', { 'data-label': 'Month' }, b.period || '—'),
        h('td', { 'data-label': 'Amount' }, fmtRs(b.amount)),
        h('td', { 'data-label': 'Due', class: b.overdue ? 'warn-text' : '' }, fmtDate(b.due_date)),
        h('td', { 'data-label': 'Status' }, b.status === 'paid' ? h('span', { class: 'chip chip-brand' }, `Paid ${fmtDate(b.paid_on)}`) : h('span', { class: 'chip chip-accent' }, b.overdue ? 'Overdue' : 'Unpaid')),
        h('td', { style: 'text-align:right' }, h('button', {
          class: 'btn btn-sm btn-ghost', type: 'button', 'data-testid': 'bill-files', 'aria-label': `Invoices for ${BILL_KIND[b.kind]} bill (${b.files})`,
          onclick: () => billFiles(b, r.canEdit, load),
        }, icon('paperclip'), b.files ? String(b.files) : null), !r.canEdit ? null : [
          b.status === 'unpaid' ? h('button', { class: 'btn btn-sm btn-primary', type: 'button', 'data-testid': 'bill-pay', onclick: () => payBill(b, load) }, 'Mark paid')
            : h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: async () => { try { await post(`/bills/${b.id}/unpay`); toast('Marked unpaid'); } catch (err) { toastError(err); } load(); } }, 'Undo paid'),
          h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => editBill(b, vendorsList, load) }, 'Edit'),
          h('button', {
            class: 'btn btn-sm btn-ghost btn-icon', type: 'button', 'aria-label': `Remove ${BILL_KIND[b.kind]} bill`,
            onclick: async () => {
              if (!(await confirmDialog({ title: 'Remove this bill?', message: `${BILL_KIND[b.kind]} · ${fmtRs(b.amount)} · due ${fmtDate(b.due_date)}`, confirmLabel: 'Remove', danger: true }))) return;
              try { await del(`/bills/${b.id}`); toast('Bill removed', { type: 'success', action: { label: 'Undo', onClick: async () => { await post(`/bills/${b.id}/restore`); load(); } } }); } catch (err) { toastError(err); }
              load();
            },
          }, icon('trash')),
        ])))))));
  }
  await load();
}
function editBill(cur, vendorsList, onDone) {
  const b = cur ?? {};
  return formDialog({
    title: cur ? 'Edit bill' : 'Add a bill', label: 'bill-editor',
    fields: [
      labelled('Type', select('kind', Object.entries(BILL_KIND).map(([value, label]) => ({ value, label })), b.kind ?? 'electricity')),
      labelled('Amount, Rs', input('amount', b.amount ?? '', { inputmode: 'decimal', required: true, autofocus: true })),
      labelled('Due date', input('due_date', b.due_date ?? '', { type: 'date', required: true })),
      labelled('For month', input('period', b.period ?? '', { type: 'month' })),
      vendorsList.length ? labelled('Company', select('vendor_id', [{ value: '', label: 'Not recorded' }, ...vendorsList.map((v) => ({ value: v.id, label: v.name }))], b.vendor_id ?? '')) : null,
      labelled('Account / reference no.', input('account_no', b.account_no ?? '', { maxlength: 60 })),
      h('div', { class: 'full' }, labelled('Notes', textarea('notes', b.notes, 2))),
    ],
    submit: (v) => {
      const body = { ...v, ...(vendorsList.length ? { vendor_id: v.vendor_id ? Number(v.vendor_id) : null } : {}) };
      return cur ? patch(`/bills/${b.id}`, { ...body, version: b.version }) : post('/bills', body);
    },
  }).then((r) => { if (r) { toast(cur ? 'Saved' : 'Bill added', { type: 'success' }); onDone?.(); } });
}
// Invoice and receipt files on a bill (PDF or photo).
const BILL_FILE_ACCEPT = '.pdf,.jpg,.jpeg,.png,.webp,.gif,.doc,.docx,.xls,.xlsx,.txt,.csv';
function billFiles(b, canEdit, onChange) {
  const box = h('div', { class: 'rec-detail', 'data-testid': 'bill-file-list' }, loading());
  let changed = false;
  const m = pageModal({ title: `${BILL_KIND[b.kind]} bill · ${fmtRs(b.amount)} · invoices`, label: 'bill-files', body: box, onClose: () => { if (changed) onChange(); } });
  const picker = h('input', { type: 'file', hidden: true, multiple: true, accept: BILL_FILE_ACCEPT, 'data-testid': 'bill-file-input' });
  picker.addEventListener('change', async () => {
    const files = [...picker.files]; picker.value = '';
    for (const raw of files) {
      try {
        const file = await shrinkImage(raw);
        await post(`/bills/${b.id}/files`, { filename: file.name, data: await readBase64(file) });
        toast(`${file.name} added`, { type: 'success' });
        changed = true;
      } catch (err) { toastError(err); }
    }
    draw();
  });
  async function draw() {
    let r;
    try { r = await get(`/bills/${b.id}/files`); } catch (err) { box.replaceChildren(h('p', { class: 'field-error' }, err.message)); return; }
    box.replaceChildren(
      canEdit ? h('div', { class: 'rec-actions' }, h('button', { class: 'btn btn-outline', type: 'button', 'data-testid': 'bill-file-add', onclick: () => picker.click() }, icon('paperclip'), 'Add invoice or receipt'), picker,
        h('span', { class: 'muted small' }, 'PDF or photo, up to 10 MB each.')) : null,
      r.files.length ? h('ul', { class: 'rec-list' }, r.files.map((f) => h('li', { 'data-testid': 'bill-file' },
        h('a', { class: 'grow', href: `/api/bill-files/${f.id}?inline=1`, target: '_blank', rel: 'noopener' }, icon(f.image ? 'image' : 'file'), ` ${f.filename}`),
        h('span', { class: 'muted small' }, `${Math.max(1, Math.round(f.size / 1024))} KB · ${f.user_name ?? ''}`),
        h('a', { class: 'btn btn-sm btn-ghost btn-icon', href: `/api/bill-files/${f.id}`, download: '', 'aria-label': `Download ${f.filename}` }, icon('download')),
        canEdit ? h('button', {
          class: 'btn btn-sm btn-ghost btn-icon', type: 'button', 'aria-label': `Remove ${f.filename}`,
          onclick: async () => {
            try {
              await del(`/bill-files/${f.id}`); changed = true;
              toast('File removed', { action: { label: 'Undo', onClick: async () => { await post(`/bill-files/${f.id}/restore`); draw(); } } });
            } catch (err) { toastError(err); }
            draw();
          },
        }, icon('trash')) : null)))
        : h('p', { class: 'muted' }, canEdit ? 'No invoice yet. Add the bill PDF or a photo of it.' : 'No invoice has been added.'));
  }
  draw();
  return m;
}
function payBill(b, onDone) {
  return formDialog({
    title: `Mark ${BILL_KIND[b.kind]} bill paid`, label: 'bill-pay', submitLabel: 'Mark paid', wide: false,
    fields: [labelled('Paid on', input('paid_on', localDateStr(), { type: 'date' })), labelled('How', input('method', '', { maxlength: 40, placeholder: 'Cash, bank transfer, app…' })), labelled('Receipt / transaction no. (optional)', input('reference', '', { maxlength: 60 }))],
    submit: (v) => post(`/bills/${b.id}/pay`, v),
  }).then((r) => { if (r) { toast(`${BILL_KIND[b.kind]} bill marked paid`, { type: 'success' }); onDone(); } });
}

// ---------- vendors ----------
async function vendors(box) {
  const list = h('div', {});
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Search vendors…', 'aria-label': 'Search vendors' });
  let q = '';
  let timer;
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { q = search.value.trim(); load(); }, 200); });
  box.replaceChildren(h('div', { class: 'toolbar' }, h('div', { class: 'search' }, icon('search'), search),
    h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'vendor-add', onclick: () => editVendor(null, load) }, icon('plus'), 'Add vendor')), list);
  async function load() {
    list.replaceChildren(loading());
    const rows = await get(`/vendors${q ? `?q=${encodeURIComponent(q)}` : ''}`);
    if (!rows.length) { list.replaceChildren(h('div', { class: 'card' }, emptyState({ iconName: 'building', title: q ? 'No vendors match' : 'No vendors yet', text: 'Keep your electrician, internet company, stationery shop and other suppliers in one place.', action: q ? undefined : { label: 'Add vendor', onClick: () => editVendor(null, load) } }))); return; }
    list.replaceChildren(h('div', { class: 'card table-wrap cards' }, h('table', { class: 'table rec-table', 'data-testid': 'vendor-table' },
      h('thead', {}, h('tr', {}, ['Vendor', 'Contact', 'Phone', 'Email', 'Used for', ''].map((x) => h('th', { scope: 'col' }, x)))),
      h('tbody', {}, rows.map((v) => h('tr', { 'data-testid': 'vendor-row' },
        h('td', { class: 'rec-name' }, h('b', {}, v.name), v.category ? h('div', { class: 'muted small' }, v.category) : null),
        h('td', { 'data-label': 'Contact' }, v.contact_name || '—'),
        h('td', { 'data-label': 'Phone' }, v.phone ? h('a', { href: `tel:${v.phone.replace(/[^0-9+]/g, '')}` }, v.phone) : '—'),
        h('td', { 'data-label': 'Email' }, v.email ? h('a', { href: `mailto:${v.email}` }, v.email) : '—'),
        h('td', { 'data-label': 'Used for' }, [v.supplies && `${v.supplies} supplies`, v.bills && `${v.bills} bills`, v.requests && `${v.requests} requests`].filter(Boolean).join(' · ') || '—'),
        h('td', { style: 'text-align:right' },
          h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => editVendor(v, load) }, 'Edit'),
          h('button', {
            class: 'btn btn-sm btn-ghost btn-icon', type: 'button', 'aria-label': `Remove ${v.name}`,
            onclick: async () => {
              if (!(await confirmDialog({ title: `Remove ${v.name}?`, message: 'Past bills, supplies and requests keep showing this name. You can restore it.', confirmLabel: 'Remove', danger: true }))) return;
              try { await del(`/vendors/${v.id}`); toast(`${v.name} removed`, { type: 'success', action: { label: 'Undo', onClick: async () => { await post(`/vendors/${v.id}/restore`); load(); } } }); } catch (err) { toastError(err); }
              load();
            },
          }, icon('trash')))))))));
  }
  await load();
}
function editVendor(cur, onDone) {
  const v = cur ?? {};
  return formDialog({
    title: cur ? `Edit ${v.name}` : 'Add a vendor', label: 'vendor-editor',
    fields: [
      labelled('Name', input('name', v.name, { required: true, maxlength: 100, autofocus: true })),
      labelled('What they supply', input('category', v.category, { maxlength: 80, placeholder: 'e.g. Electrician, Internet, Stationery' })),
      labelled('Contact person', input('contact_name', v.contact_name, { maxlength: 80 })),
      labelled('Phone', input('phone', v.phone, { type: 'tel', maxlength: 80 })),
      labelled('Email', input('email', v.email, { type: 'email', maxlength: 120 })),
      h('div', { class: 'full' }, labelled('Address', textarea('address', v.address, 2))),
      h('div', { class: 'full' }, labelled('Notes', textarea('notes', v.notes, 2, { placeholder: 'Account no., rates, opening hours…' }))),
    ],
    submit: (x) => (cur ? patch(`/vendors/${v.id}`, { ...x, version: v.version }) : post('/vendors', x)),
  }).then((r) => { if (r) { toast(cur ? 'Saved' : `${r.name} added`, { type: 'success' }); onDone?.(); } });
}

// ---------- announcements ----------
async function announcements(box) {
  const list = h('div', {});
  box.replaceChildren(h('div', { class: 'toolbar' }, h('span', { class: 'muted small grow' }, 'Announcements show on everyone\'s Home page until they dismiss them or the end date passes.'),
    h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'ann-add', onclick: () => editAnn(null, load) }, icon('plus'), 'New announcement')), list);
  async function load() {
    list.replaceChildren(loading());
    const rows = await get(`/announcements?all=1&today=${localDateStr()}`);
    if (!rows.length) { list.replaceChildren(h('div', { class: 'card' }, emptyState({ iconName: 'bell', title: 'No announcements', text: 'Tell everyone about closures, new rules, visitors or events.', action: { label: 'New announcement', onClick: () => editAnn(null, load) } }))); return; }
    list.replaceChildren(h('ul', { class: 'rec-list card card-pad', 'data-testid': 'ann-list' }, rows.map((a) => h('li', {},
      h('span', {}, h('b', {}, a.title), a.pinned ? h('span', { class: 'chip chip-brand', style: 'margin-left:6px' }, 'Pinned') : null, a.expired ? h('span', { class: 'chip', style: 'margin-left:6px' }, 'Ended') : null,
        a.body ? h('div', { class: 'muted small' }, a.body.slice(0, 200)) : null),
      h('span', { class: 'muted small' }, `${a.author ?? ''} · ${timeAgo(a.created_at)}${a.expires_on ? ` · until ${fmtDate(a.expires_on)}` : ''}`),
      h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => editAnn(a, load) }, 'Edit'),
      h('button', {
        class: 'btn btn-sm btn-ghost btn-icon', type: 'button', 'aria-label': `Remove ${a.title}`,
        onclick: async () => { if (!(await confirmDialog({ title: 'Remove this announcement?', message: a.title, confirmLabel: 'Remove', danger: true }))) return; try { await del(`/announcements/${a.id}`); toast('Removed'); } catch (err) { toastError(err); } load(); },
      }, icon('trash'))))));
  }
  await load();
}
function editAnn(cur, onDone) {
  const a = cur ?? {};
  return formDialog({
    title: cur ? 'Edit announcement' : 'New announcement', label: 'ann-editor', submitLabel: cur ? 'Save' : 'Post', wide: false,
    fields: [
      labelled('Title', input('title', a.title, { required: true, maxlength: 120, autofocus: true, placeholder: 'e.g. Office closed on Friday' })),
      labelled('Message', textarea('body', a.body, 4)),
      labelled('Show until (optional)', input('expires_on', a.expires_on ?? '', { type: 'date' })),
      h('label', { class: 'switch-row small' }, h('input', { type: 'checkbox', name: 'pinned', checked: Boolean(a.pinned) }), 'Pin to the top'),
    ],
    submit: (v) => (cur ? patch(`/announcements/${a.id}`, { ...v, version: a.version }) : post(`/announcements?today=${localDateStr()}`, v)),
  }).then((r) => { if (r) { toast(cur ? 'Saved' : 'Announcement posted. Everyone will see it on Home.', { type: 'success' }); onDone?.(); } });
}
