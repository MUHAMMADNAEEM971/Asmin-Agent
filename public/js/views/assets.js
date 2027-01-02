// IT assets and equipment: summary, search and filters, reports/export, and an asset page with
// hand over / return / transfer, repairs and services, and the full history.
import { h, icon, localDateStr, timeAgo } from '../dom.js';
import { get, post, patch, del } from '../api.js';
import { isAdmin, canManage, store } from '../state.js';
import { confirmDialog, toast, toastError, popupMenu } from '../ui.js';
import { loading, emptyState } from '../components.js';
import { pageModal, details, select, input, datalistInput, labelled, formDialog, exportButton, fmtDate, fmtRs, daysUntil, statTile } from '../records.js';

export const STATUS_LABEL = { available: 'Available', assigned: 'Assigned', repair: 'Under repair', damaged: 'Damaged', retired: 'Retired' };
const CONDITION_LABEL = { new: 'New', good: 'Good', fair: 'Fair', poor: 'Poor', damaged: 'Damaged' };
const KIND_LABEL = { repair: 'Repair', service: 'Service', upgrade: 'Upgrade', inspection: 'Inspection' };
const statusChip = (s) => h('span', { class: `chip rec-status as-${s}` }, STATUS_LABEL[s] ?? s);
const REPORTS = [['inventory', 'Inventory'], ['assignments', 'Assets by employee'], ['warranty', 'Warranty'], ['handovers', 'Handover and return log']];

let metaCache = null;
const loadMeta = async () => { metaCache = await get('/assets/meta'); return metaCache; };

export default {
  title: 'Assets',
  async render(el) {
    const admin = isAdmin();
    let meta = await loadMeta();
    const today = localDateStr();
    const f = { q: '', status: 'in_use', category: '', warranty: '', ...store.get('assetFilters', {}) };
    f.q = '';
    const stats = h('div', { class: 'rec-stats' });
    const alertBox = h('div', {});
    const body = h('div', {});
    const search = h('input', { class: 'input', type: 'search', placeholder: 'Search asset ID, name, serial, person…', 'aria-label': 'Search assets', 'data-testid': 'asset-search' });
    const statusSel = select('status', [{ value: 'in_use', label: 'All in use' }, { value: '', label: 'Everything' }, ...meta.statuses], f.status, { 'aria-label': 'Filter by status', 'data-testid': 'asset-status' });
    const catSel = select('category', [{ value: '', label: 'All categories' }, ...meta.categories], f.category, { 'aria-label': 'Filter by category', 'data-testid': 'asset-category' });
    const warSel = select('warranty', [{ value: '', label: 'Any warranty' }, { value: 'expiring', label: 'Warranty ends in 30 days' }, { value: 'expired', label: 'Warranty expired' }, { value: 'none', label: 'No warranty recorded' }], f.warranty, { 'aria-label': 'Filter by warranty', 'data-testid': 'asset-warranty' });
    const qs = (extra = {}) => new URLSearchParams(Object.entries({ ...f, today, ...extra }).filter(([, v]) => v)).toString();
    let timer;
    search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { f.q = search.value.trim(); load(); }, 200); });
    for (const [s, k] of [[statusSel, 'status'], [catSel, 'category'], [warSel, 'warranty']]) s.addEventListener('change', () => { f[k] = s.value; load(); });
    const reportBtn = h('button', {
      class: 'btn btn-outline', type: 'button', 'data-testid': 'asset-reports', 'aria-haspopup': 'menu',
      onclick: () => popupMenu(reportBtn, REPORTS.map(([k, l]) => ({ label: l, icon: 'table', onClick: () => showReport(k, l, qs) }))),
    }, icon('chart'), 'Reports');

    el.append(
      h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Assets'), h('div', { class: 'muted small' }, 'Company equipment: who has what, warranty and repairs.')),
        admin ? h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'asset-add', onclick: () => editAsset(null, meta, async (d) => { meta = await loadMeta(); await load(); openAsset(d.asset.id, load); }) }, icon('plus'), 'Add asset') : null),
      stats, alertBox,
      h('div', { class: 'toolbar' }, h('div', { class: 'search' }, icon('search'), search), statusSel, catSel, warSel, reportBtn,
        exportButton((fmt) => `/api/assets/export?report=inventory&format=${fmt}&${qs()}`, { testid: 'asset-export' })),
      body);

    const setFilter = (k, v) => { f[k] = v; ({ status: statusSel, warranty: warSel, category: catSel })[k].value = v; load(); };
    async function load() {
      store.set('assetFilters', { status: f.status, category: f.category, warranty: f.warranty });
      body.replaceChildren(loading());
      const [rows, s] = await Promise.all([get(`/assets?${qs()}`), get(`/assets/summary?today=${today}`)]);
      stats.replaceChildren(
        statTile({ label: 'Total', value: s.total, testid: 'asset-stat-total', onClick: () => setFilter('status', '') }),
        statTile({ label: 'Assigned', value: s.byStatus.assigned, testid: 'asset-stat-assigned', onClick: () => setFilter('status', 'assigned') }),
        statTile({ label: 'Available', value: s.byStatus.available, testid: 'asset-stat-available', onClick: () => setFilter('status', 'available') }),
        statTile({ label: 'Under repair', value: s.byStatus.repair, onClick: () => setFilter('status', 'repair') }),
        statTile({ label: 'Damaged', value: s.byStatus.damaged, onClick: () => setFilter('status', 'damaged') }),
        statTile({ label: 'Value in use', value: fmtRs(s.value) }));
      alertBox.replaceChildren(s.warrantyExpiring || s.warrantyExpired ? h('div', { class: 'banner banner-accent', role: 'status', 'data-testid': 'warranty-alert' }, icon('alert'),
        h('span', {}, [s.warrantyExpiring && `${s.warrantyExpiring} warrant${s.warrantyExpiring === 1 ? 'y ends' : 'ies end'} in the next 30 days`, s.warrantyExpired && `${s.warrantyExpired} expired`].filter(Boolean).join(' · ')),
        h('button', { class: 'btn btn-sm btn-outline', type: 'button', onclick: () => setFilter('warranty', s.warrantyExpiring ? 'expiring' : 'expired') }, 'Show')) : null);
      if (!rows.length) {
        const filtered = f.q || f.category || f.warranty || (f.status && f.status !== 'in_use');
        body.replaceChildren(h('div', { class: 'card' }, emptyState({
          iconName: 'laptop', title: filtered ? 'Nothing matches' : 'No assets yet',
          text: filtered ? 'Try another search or filter.' : admin ? 'Add laptops, monitors, phones and other equipment to track who has them.' : 'An admin adds assets.',
          action: admin && !filtered ? { label: 'Add asset', onClick: () => editAsset(null, meta, load) } : undefined,
        })));
        return;
      }
      body.replaceChildren(h('div', { class: 'card table-wrap cards' }, h('table', { class: 'table rec-table', 'data-testid': 'asset-table' },
        h('thead', {}, h('tr', {}, ['Asset ID', 'Asset', 'Serial number', 'Status', 'With', 'Warranty'].map((x) => h('th', { scope: 'col' }, x)))),
        h('tbody', {}, rows.map((a) => {
          const days = a.warranty_until ? daysUntil(a.warranty_until, today) : null;
          return h('tr', {
            class: 'rec-row', tabindex: 0, 'data-testid': 'asset-row', 'data-asset': a.asset_tag,
            onclick: () => openAsset(a.id, load), onkeydown: (ev) => { if (ev.key === 'Enter') openAsset(a.id, load); },
          },
          h('td', { 'data-label': 'Asset ID' }, h('code', {}, a.asset_tag)),
          h('td', { class: 'rec-name' }, h('b', {}, a.name), h('div', { class: 'muted small' }, [meta.categories.find((c) => c.value === a.category)?.label, [a.brand, a.model].filter(Boolean).join(' ')].filter(Boolean).join(' · '))),
          h('td', { 'data-label': 'Serial' }, a.serial_number || '—'),
          h('td', { 'data-label': 'Status' }, statusChip(a.status), a.open_repairs && a.status !== 'repair' ? h('span', { class: 'chip chip-accent' }, 'service open') : null),
          h('td', { 'data-label': 'With' }, a.employee_name ? h('span', {}, a.employee_name, h('div', { class: 'muted small' }, a.assigned_on ? `since ${fmtDate(a.assigned_on)}` : '')) : '—'),
          h('td', { 'data-label': 'Warranty', class: days !== null && days <= 30 && a.status !== 'retired' ? 'warn-text' : '' },
            a.warranty_until ? `${fmtDate(a.warranty_until)}${days < 0 ? ' (expired)' : days <= 30 ? ` (${days} d)` : ''}` : '—'));
        })))));
    }
    await load();
  },
};

async function showReport(kind, title, qs) {
  let r;
  try { r = await get(`/assets/report?report=${kind}&${qs()}`); } catch (err) { toastError(err); return; }
  const m = pageModal({
    title, label: 'asset-report',
    body: h('div', {},
      h('div', { class: 'toolbar' }, h('span', { class: 'muted' }, `${r.count} row${r.count === 1 ? '' : 's'}`), h('span', { class: 'grow' }),
        exportButton((fmt) => `/api/assets/export?report=${kind}&format=${fmt}&${qs()}`, { testid: 'report-export' })),
      r.rows.length ? h('div', { class: 'table-wrap rec-report' }, h('table', { class: 'table', 'data-testid': 'report-table' },
        h('thead', {}, h('tr', {}, r.header.map((x) => h('th', { scope: 'col' }, x)))),
        h('tbody', {}, r.rows.map((row) => h('tr', {}, row.map((v) => h('td', {}, v === '' || v === null ? '—' : String(v))))))))
        : h('p', { class: 'muted' }, 'Nothing to show for these filters.')),
  });
  m.el.classList.add('modal-wide');
}

function editAsset(current, meta, onDone) {
  const a = current ?? {};
  const cat = select('category', [{ value: '', label: 'Choose…' }, ...meta.categories], a.category ?? '', { required: true });
  const tag = input('asset_tag', a.asset_tag, { maxlength: 40 });
  const tagHint = h('div', { class: 'field-hint' });
  const showNext = () => { const c = meta.categories.find((x) => x.value === cat.value); tag.placeholder = c?.next ?? 'e.g. LAP-0001'; tagHint.textContent = current ? '' : c ? `Leave empty to use ${c.next}` : 'Choose a category for an automatic ID'; };
  cat.addEventListener('change', showNext);
  showNext();
  const tagField = labelled('Asset ID', tag); tagField.append(tagHint);
  // Editing: who has it. Changing it here records a proper handover, transfer or return (history kept).
  const canMove = current && ['available', 'assigned'].includes(a.status);
  const people = meta.employees.map((e) => ({ value: e.id, label: `${e.name} (${e.emp_code})` }));
  if (a.employee_id && !people.some((p) => p.value === a.employee_id)) people.unshift({ value: a.employee_id, label: a.employee_name ?? 'Current holder' });
  const holder = canMove ? select('employee_id', [{ value: '', label: 'Nobody: in stock' }, ...people], a.employee_id ?? '') : null;
  const holderField = canMove ? labelled('With', holder) : null;
  if (holderField) holderField.append(h('div', { class: 'field-hint' }, 'Choose another person to hand it over to them today, or "Nobody" to take it back into stock.'));
  return formDialog({
    title: current ? `Edit ${a.asset_tag}` : 'Add asset', label: 'asset-editor', submitLabel: current ? 'Save' : 'Add asset',
    fields: [
      labelled('Name', input('name', a.name, { required: true, maxlength: 120, autofocus: true, placeholder: 'e.g. Dell Latitude 5440' })),
      labelled('Category', cat),
      tagField,
      labelled('Serial number', input('serial_number', a.serial_number, { maxlength: 80 })),
      labelled('Brand', datalistInput('brand', a.brand, meta.brands, { maxlength: 80 })),
      labelled('Model', input('model', a.model, { maxlength: 80 })),
      labelled('Purchase date', input('purchase_date', a.purchase_date, { type: 'date' })),
      labelled('Purchase price (Rs)', input('purchase_price', a.purchase_price ?? '', { inputmode: 'decimal', placeholder: 'e.g. 185000' })),
      labelled('Warranty until', input('warranty_until', a.warranty_until, { type: 'date' })),
      labelled('Condition', select('condition', meta.conditions, a.condition ?? 'good')),
      labelled('Vendor', datalistInput('vendor', a.vendor, meta.vendors, { maxlength: 80 })),
      labelled('Invoice number', input('invoice_no', a.invoice_no, { maxlength: 60 })),
      labelled('Location', datalistInput('location', a.location, meta.locations, { maxlength: 80, placeholder: 'e.g. Head office, 2nd floor' })),
      current ? holderField : labelled('Hand over to (optional)', select('employee_id', [{ value: '', label: 'Keep in stock' }, ...meta.employees.map((e) => ({ value: e.id, label: `${e.name} (${e.emp_code})` }))], '')),
      h('div', { class: 'full' }, labelled('Notes', h('textarea', { class: 'textarea', name: 'notes', rows: 2, maxlength: 2000 }, a.notes ?? ''))),
    ],
    submit: async (v) => {
      const body = { ...v };
      if (!current) body.employee_id = v.employee_id ? Number(v.employee_id) : null;
      else delete body.employee_id;
      let r = current ? await patch(`/assets/${a.id}`, { ...body, version: a.version }) : await post('/assets', body);
      const to = canMove && v.employee_id ? Number(v.employee_id) : null;
      const from = a.status === 'assigned' ? a.employee_id : null;
      if (canMove && to !== from) {
        const who = (id) => people.find((p) => p.value === id)?.label ?? 'them';
        try {
          if (from && to) r = await post(`/assets/${a.id}/transfer`, { employee_id: to, on: today(), condition: v.condition });
          else if (to) r = await post(`/assets/${a.id}/assign`, { employee_id: to, assigned_on: today(), condition: v.condition });
          else r = await post(`/assets/${a.id}/return`, { returned_on: today(), condition: v.condition, status: 'available' });
          toast(to ? `Saved. Now with ${who(to)}.` : 'Saved. Back in stock.', { type: 'success' });
        } catch (err) {
          toast(`Details saved, but it could not be moved: ${err.message}`, { type: 'error' });
        }
        return r;
      }
      toast(current ? 'Saved' : `${r.asset.asset_tag} added`, { type: 'success' });
      return r;
    },
  }).then((r) => { if (r) onDone?.(r); return r; });
}

const today = () => localDateStr();
const employeeOptions = (meta, exceptId) => [{ value: '', label: 'Choose a person…' }, ...meta.employees.filter((e) => e.id !== exceptId).map((e) => ({ value: e.id, label: `${e.name} (${e.emp_code})${e.department ? ` · ${e.department}` : ''}` }))];

export async function openAsset(id, onChange) {
  const admin = isAdmin();
  const handler = canManage();
  let d;
  try { d = await get(`/assets/${id}`); } catch (err) { toastError(err); return; }
  const meta = handler ? (metaCache ?? await loadMeta()) : null;
  let tab = 'details';
  const content = h('div', { class: 'rec-detail', 'data-testid': 'asset-detail' });
  const m = pageModal({ title: `${d.asset.asset_tag} · ${d.asset.name}`, label: 'asset', body: content });
  m.el.classList.add('modal-wide');
  const refresh = (data) => { d = data; draw(); onChange?.(); };
  const act = (fn) => async () => { try { const r = await fn(); if (r) refresh(r); } catch (err) { toastError(err); } };

  function actions() {
    const a = d.asset;
    if (!handler || a.deleted_at) return null;
    const openJob = d.maintenance.find((x) => !x.closed_on && x.kind === 'repair');
    const b = (label, ic, testid, fn, cls = 'btn-outline') => h('button', { class: `btn ${cls}`, type: 'button', 'data-testid': testid, onclick: act(fn) }, icon(ic), label);
    return h('div', { class: 'rec-actions' },
      a.status === 'available' ? b('Hand over', 'user', 'asset-assign', () => assignDialog(a), 'btn-primary') : null,
      a.status === 'assigned' ? b('Give to someone else', 'move', 'asset-transfer', () => transferDialog(a)) : null,
      a.status === 'assigned' ? b('Record return', 'undo', 'asset-return', () => returnDialog(a), 'btn-primary') : null,
      ['available', 'damaged'].includes(a.status) ? b('Send for repair', 'settings', 'asset-repair', () => maintenanceDialog(a, 'repair')) : null,
      openJob ? b('Repair finished', 'check', 'asset-repair-done', () => closeDialog(openJob), 'btn-primary') : null,
      a.status !== 'retired' ? b('Log service', 'history', 'asset-service', () => maintenanceDialog(a, 'service')) : null,
      admin ? h('button', {
        class: 'btn btn-ghost', type: 'button', 'aria-label': 'More actions', 'data-testid': 'asset-more',
        onclick: (ev) => popupMenu(ev.currentTarget, [
          { label: 'Edit details', icon: 'settings', onClick: act(() => editAsset(a, meta)) },
          a.status === 'available' ? { label: 'Mark damaged', icon: 'alert', onClick: act(() => setStatus(a, 'damaged')) } : null,
          ['damaged', 'retired'].includes(a.status) ? { label: 'Back in stock', icon: 'restore', onClick: act(() => setStatus(a, 'available')) } : null,
          ['available', 'damaged'].includes(a.status) ? { label: 'Retire', icon: 'layers', onClick: act(() => setStatus(a, 'retired')) } : null,
          a.status !== 'assigned' ? { label: 'Remove', icon: 'trash', onClick: act(() => removeAsset(a)) } : null,
        ]),
      }, icon('more')) : null);
  }

  function draw() {
    const a = d.asset;
    const tabs = h('div', { class: 'tabs', role: 'tablist' }, [['details', 'Details'], ['assignments', `Handovers (${d.assignments.length})`], ['maintenance', `Repairs & services (${d.maintenance.length})`], ['history', 'History']]
      .map(([k, l]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(tab === k), 'data-tab': k, onclick: () => { tab = k; draw(); } }, l)));
    const head = h('div', { class: 'rec-head' }, statusChip(a.status), a.employee_name ? h('span', {}, 'with ', h('b', {}, a.employee_name), a.assigned_on ? ` since ${fmtDate(a.assigned_on)}` : '') : null);
    content.replaceChildren(head, actions(), tabs, ({ details: detailsTab, assignments, maintenance, history })[tab]());
    if (!m.el.contains(document.activeElement)) tabs.querySelector('[aria-selected="true"]')?.focus();
  }
  const detailsTab = () => {
    const a = d.asset;
    const days = a.warranty_until ? daysUntil(a.warranty_until, today()) : null;
    return details([
      ['Asset ID', h('code', {}, a.asset_tag)], ['Category', metaCache?.categories.find((c) => c.value === a.category)?.label ?? a.category],
      ['Brand', a.brand], ['Model', a.model], ['Serial number', a.serial_number], ['Condition', CONDITION_LABEL[a.condition]],
      ['Purchase date', fmtDate(a.purchase_date)], ['Purchase price', fmtRs(a.purchase_price)], ['Vendor', a.vendor], ['Invoice number', a.invoice_no],
      ['Warranty until', a.warranty_until ? h('span', { class: days !== null && days <= 30 ? 'warn-text' : '' }, `${fmtDate(a.warranty_until)}${days < 0 ? ' · expired' : ` · ${days} days left`}`) : ''],
      ['Location', a.location], ['Notes', a.notes],
    ]);
  };
  const assignments = () => (d.assignments.length ? h('ul', { class: 'rec-list', 'data-testid': 'asset-assignments' }, d.assignments.map((g) => h('li', {},
    h('span', {}, h('b', {}, g.employee_name), h('span', { class: 'muted' }, ` (${g.emp_code})`)),
    h('span', { class: 'small' }, `Handed over ${fmtDate(g.assigned_on)}${g.condition_out ? ` · ${CONDITION_LABEL[g.condition_out]}` : ''}`, ' → ',
      g.returned_on ? `returned ${fmtDate(g.returned_on)}${g.condition_in ? ` · ${CONDITION_LABEL[g.condition_in]}` : ''}` : h('b', {}, 'still with them')),
    g.note_out || g.note_in ? h('span', { class: 'muted small' }, [g.note_out, g.note_in].filter(Boolean).join(' · ')) : null)))
    : h('p', { class: 'muted' }, 'Never handed over.'));
  const maintenance = () => (d.maintenance.length ? h('ul', { class: 'rec-list', 'data-testid': 'asset-maintenance' }, d.maintenance.map((x) => h('li', {},
    h('span', {}, h('b', {}, KIND_LABEL[x.kind]), ` ${x.description}`),
    h('span', { class: 'small' }, `${fmtDate(x.opened_on)} → ${x.closed_on ? fmtDate(x.closed_on) : 'open'}${x.vendor ? ` · ${x.vendor}` : ''}${x.cost !== null ? ` · ${fmtRs(x.cost)}` : ''}`),
    x.result ? h('span', { class: 'muted small' }, x.result) : null,
    !x.closed_on && handler ? h('button', { class: 'btn btn-sm btn-outline', type: 'button', onclick: act(() => closeDialog(x)) }, 'Close') : null)))
    : h('p', { class: 'muted' }, 'No repairs or services recorded.'));
  const LABEL = { created: 'Added', updated: 'Changed', assigned: 'Handed over', returned: 'Returned', transferred: 'Transferred', retired: 'Retired', deleted: 'Removed', restored: 'Restored', maintenance_opened: 'Work started', maintenance_closed: 'Work finished' };
  const history = () => h('ul', { class: 'rec-list', 'data-testid': 'asset-history' }, d.history.map((x) => {
    const c = x.changes ?? {};
    const text = c.employee ? `${c.employee}${c.on ? ` · ${fmtDate(c.on)}` : ''}` : c.from || c.to ? `${c.from ?? ''} → ${c.to ?? ''}` : c.description ?? Object.entries(c).filter(([, v]) => v && typeof v === 'object').map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v.from ?? '—'} → ${v.to ?? '—'}`).join(', ');
    return h('li', {}, h('span', {}, h('b', {}, LABEL[x.action] ?? x.action), ' ', h('span', { class: 'muted' }, text)), h('span', { class: 'muted small' }, `${x.user_name ?? 'system'} · ${timeAgo(x.created_at)}`));
  }));

  const assignDialog = (a) => formDialog({
    title: `Hand over ${a.asset_tag}`, label: 'asset-assign', submitLabel: 'Hand over',
    fields: [labelled('To', select('employee_id', employeeOptions(meta), '', { required: true })), labelled('Date', input('assigned_on', today(), { type: 'date' })),
      labelled('Condition', select('condition', meta.conditions, a.condition)), labelled('Note', input('note', '', { maxlength: 300, placeholder: 'e.g. with charger and bag' }))],
    submit: (v) => post(`/assets/${a.id}/assign`, { ...v, employee_id: Number(v.employee_id) || null }),
  });
  const transferDialog = (a) => formDialog({
    title: `Give ${a.asset_tag} to someone else`, label: 'asset-transfer', submitLabel: 'Transfer',
    fields: [labelled('From', input('from', a.employee_name, { disabled: true })), labelled('To', select('employee_id', employeeOptions(meta, a.employee_id), '', { required: true })),
      labelled('Date', input('on', today(), { type: 'date' })), labelled('Condition', select('condition', meta.conditions, a.condition)),
      h('div', { class: 'full' }, labelled('Note', input('note', '', { maxlength: 300 })))],
    submit: (v) => post(`/assets/${a.id}/transfer`, { ...v, employee_id: Number(v.employee_id) || null }),
  });
  const returnDialog = (a) => formDialog({
    title: `Return of ${a.asset_tag} from ${a.employee_name}`, label: 'asset-return', submitLabel: 'Record return',
    fields: [labelled('Date', input('returned_on', today(), { type: 'date' })), labelled('Condition now', select('condition', meta.conditions, a.condition)),
      labelled('After the return', select('status', [{ value: 'available', label: 'Back in stock' }, { value: 'repair', label: 'Goes for repair' }, { value: 'damaged', label: 'Damaged' }], 'available')),
      labelled('Note', input('note', '', { maxlength: 300, placeholder: 'e.g. charger missing' })),
      h('div', { class: 'full' }, labelled('Repair note (if it goes for repair)', input('repair_note', '', { maxlength: 500 })))],
    submit: (v) => post(`/assets/${a.id}/return`, v),
  });
  const maintenanceDialog = (a, kind) => formDialog({
    title: kind === 'repair' ? `Send ${a.asset_tag} for repair` : `Log work on ${a.asset_tag}`, label: 'asset-maint', submitLabel: 'Save',
    fields: [kind === 'repair' ? h('input', { type: 'hidden', name: 'kind', value: 'repair' }) : labelled('Type', select('kind', ['service', 'upgrade', 'inspection'].map((k) => ({ value: k, label: KIND_LABEL[k] })), 'service')),
      labelled('Date', input('opened_on', today(), { type: 'date' })),
      h('div', { class: 'full' }, labelled(kind === 'repair' ? 'Problem' : 'Work', input('description', '', { required: true, maxlength: 500 }))),
      labelled('Vendor / technician', input('vendor', '', { maxlength: 80 })), labelled('Estimated cost (Rs)', input('cost', '', { inputmode: 'decimal' }))],
    submit: (v) => post(`/assets/${a.id}/maintenance`, v),
  });
  const closeDialog = (job) => formDialog({
    title: `${KIND_LABEL[job.kind]} finished`, label: 'asset-close', submitLabel: 'Close',
    fields: [labelled('Date', input('closed_on', today(), { type: 'date' })), labelled('Final cost (Rs)', input('cost', job.cost ?? '', { inputmode: 'decimal' })),
      job.kind === 'repair' ? labelled('Now', select('status', [{ value: 'available', label: 'Back in stock' }, { value: 'damaged', label: 'Could not be fixed (damaged)' }, { value: 'retired', label: 'Retire it' }], 'available')) : null,
      job.kind === 'repair' ? labelled('Condition', select('condition', meta.conditions, d.asset.condition)) : null,
      h('div', { class: 'full' }, labelled('Result', input('result', '', { maxlength: 500, placeholder: 'e.g. keyboard replaced' })))],
    submit: (v) => post(`/asset-maintenance/${job.id}/close`, v),
  });
  async function setStatus(a, status) {
    if (status === 'retired' && !(await confirmDialog({ title: `Retire ${a.asset_tag}?`, message: 'It stays in the records and reports but is no longer counted as in use.', confirmLabel: 'Retire' }))) return null;
    const r = await patch(`/assets/${a.id}`, { version: a.version, status });
    toast(`${a.asset_tag}: ${STATUS_LABEL[status]}`, { type: 'success' });
    return r;
  }
  async function removeAsset(a) {
    if (!(await confirmDialog({ title: `Remove ${a.asset_tag}?`, message: 'It moves to the removed list and can be restored. Its history is kept.', confirmLabel: 'Remove', danger: true }))) return null;
    await del(`/assets/${a.id}`);
    toast(`${a.asset_tag} removed`, { type: 'success', action: { label: 'Undo', onClick: async () => { await post(`/assets/${a.id}/restore`); onChange?.(); } } });
    m.close(); onChange?.();
    return null;
  }
  draw();
}
