// Expenses (petty cash) for managers and admins: funds with a running balance, money spent and
// received, categories, receipts, monthly charts, Excel/CSV import of cash-book sheets and export.
// Edits send the version they started from; deletes are soft with Undo; every change has history.
import { h, icon, localDateStr, timeAgo, fmtDateTime } from '../dom.js';
import { get, post, patch, del } from '../api.js';
import { toast, toastError, modal, field, setFieldError, confirmDialog, popupMenu } from '../ui.js';
import { store } from '../state.js';
import { canEditExpenses } from '../shell.js';
import { loading, emptyState } from '../components.js';
import { groupedChart, hbarChart } from '../charts.js';
import { fmtBytes } from '../attachments.js';

const RECEIPT_ACCEPT = '.png,.jpg,.jpeg,.gif,.webp,.pdf';
const METHOD_LABEL = { '': 'Not set', cash: 'Cash', bank: 'Bank transfer', card: 'Card', mobile_wallet: 'Mobile wallet (NayaPay, JazzCash…)', other: 'Other' };

const nf = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
export const fmtMoney = (n) => `${n < 0 ? '−' : ''}Rs ${nf.format(Math.abs(n))}`;
const fmtCompact = (n) => (n >= 1e6 ? `${nf.format(Math.round(n / 1e5) / 10)}M` : n >= 1e3 ? `${nf.format(Math.round(n / 100) / 10)}k` : String(n));
const fmtDay = (d) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const fmtMonth = (m) => new Date(`${m}-01T00:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
const fmtMonthShort = (m) => new Date(`${m}-01T00:00:00`).toLocaleDateString(undefined, { month: 'short', year: '2-digit' });
const monthEnd = (m) => { const [y, mo] = m.split('-').map(Number); return `${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}`; };

export function readBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    r.readAsDataURL(file);
  });
}
const MAX_RECEIPT_MB = 10;
const MAX_RECEIPTS = 10;
const touch = () => window.matchMedia?.('(pointer: coarse)').matches;
/** Phone photos are often 3–12 MB: shrink large ones to a sharp 2000 px JPEG before upload. */
export async function shrinkImage(file) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || !window.createImageBitmap) return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    if (scale === 1 && file.size < 1.5 * 1024 * 1024) { bmp.close?.(); return file; }
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height); bmp.close?.();
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' });
  } catch { return file; }
}
/** Small preview as a data: URL (the CSP allows data: images, not blob:). */
async function thumbnail(file) {
  if (!file.type.startsWith('image/') || !window.createImageBitmap) return null;
  try {
    const bmp = await createImageBitmap(file);
    const s = 96 / Math.max(bmp.width, bmp.height);
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * s)); c.height = Math.max(1, Math.round(bmp.height * s));
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height); bmp.close?.();
    return c.toDataURL('image/jpeg', 0.7);
  } catch { return null; }
}
/** "Take photo" (phones: opens the camera) and "Choose file" buttons sharing one handler. */
function receiptPickers(onFiles) {
  const mk = (attrs) => {
    const input = h('input', { type: 'file', hidden: true, ...attrs });
    input.addEventListener('change', () => { const files = [...input.files]; input.value = ''; if (files.length) onFiles(files); });
    return input;
  };
  const camera = mk({ accept: 'image/*', capture: 'environment', 'data-testid': 'xp-receipt-camera' });
  const chooser = mk({ accept: RECEIPT_ACCEPT, multiple: true, 'data-testid': 'xp-receipt-input' });
  return [
    touch() ? h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => camera.click() }, icon('image'), 'Take photo') : null,
    h('button', { class: 'btn btn-outline btn-sm', type: 'button', 'data-testid': 'xp-receipt-add', onclick: () => chooser.click() }, icon('paperclip'), touch() ? 'Choose file' : 'Add receipt'),
    camera, chooser,
  ];
}
const download = (href) => { const a = h('a', { href, download: '' }); document.body.append(a); a.click(); a.remove(); };

export default {
  title: 'Expenses',
  async render(el) {
    let meta = await get('/expenses/meta');
    const catLabel = Object.fromEntries(meta.categories.map((c) => [c.value, c.label]));
    const thisMonth = localDateStr().slice(0, 7);
    const f = {
      fund: store.get('xpFund', 'all'),
      period: store.get('xpPeriod', 'month:' + thisMonth),
      category: '', q: '',
    };
    if (f.fund !== 'all' && !meta.funds.some((x) => String(x.id) === String(f.fund))) f.fund = 'all';

    // People with "Can view" access see everything but get no buttons that change data (the API refuses too).
    const canEdit = canEditExpenses();
    const head = h('div', { class: 'page-head' },
      h('div', {}, h('h1', {}, 'Expenses', canEdit ? null : h('span', { class: 'chip xp-viewonly', 'data-testid': 'xp-view-only' }, icon('eye'), 'View only')),
        h('div', { class: 'muted small' }, 'Petty cash: what was spent, what came in, and what is left in each fund.')),
      h('div', { class: 'row-gap' },
        canEdit ? h('button', { class: 'btn btn-outline', type: 'button', 'data-testid': 'xp-import', onclick: () => importDialog() }, icon('upload'), 'Import') : null,
        h('button', { class: 'btn btn-outline', type: 'button', 'data-testid': 'xp-export', onclick: (e) => popupMenu(e.currentTarget, [
          { label: 'Download Excel', icon: 'download', onClick: () => exportAs('xlsx') },
          { label: 'Download CSV', icon: 'download', onClick: () => exportAs('csv') },
          { label: 'Download PDF', icon: 'download', onClick: () => exportAs('pdf') },
        ]) }, icon('download'), 'Export'),
        canEdit ? h('button', { class: 'btn btn-outline', type: 'button', 'data-testid': 'xp-add-received', onclick: () => editor({ kind: 'received' }) }, icon('plus'), 'Cash received') : null,
        canEdit ? h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'xp-add', onclick: () => editor({ kind: 'expense' }) }, icon('plus'), 'Add expense') : null));

    const fundSel = h('select', { class: 'select', 'aria-label': 'Fund', 'data-testid': 'xp-fund' });
    const periodSel = h('select', { class: 'select', 'aria-label': 'Period', 'data-testid': 'xp-period' });
    const catSel = h('select', { class: 'select', 'aria-label': 'Category', 'data-testid': 'xp-category' },
      h('option', { value: '' }, 'All categories'), meta.categories.map((c) => h('option', { value: c.value }, c.label)));
    const search = h('input', { class: 'input', type: 'search', placeholder: 'Search details, vendor, notes…', 'aria-label': 'Search expenses', 'data-testid': 'xp-search' });
    let searchTimer;
    search.addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { f.q = search.value; load(); }, 250); });
    fundSel.addEventListener('change', () => { f.fund = fundSel.value; store.set('xpFund', f.fund); load(); });
    periodSel.addEventListener('change', () => { f.period = periodSel.value; store.set('xpPeriod', f.period); load(); });
    catSel.addEventListener('change', () => { f.category = catSel.value; load(); });
    const filters = h('div', { class: 'xp-filters' }, fundSel, periodSel, catSel, search,
      canEdit ? h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => fundsDialog() }, 'Manage funds') : null);

    const body = h('div', {});
    el.append(head, filters, body);

    function fillFundSelect(funds) {
      fundSel.replaceChildren(h('option', { value: 'all' }, 'All funds'),
        ...funds.map((x) => h('option', { value: String(x.id) }, x.name)));
      fundSel.value = String(f.fund);
    }
    function fillPeriodSelect(months) {
      // A month picked in the monthly balances table may have no entries: keep it in the list.
      const set = new Set([thisMonth, ...months, ...(f.period.startsWith('month:') ? [f.period.slice(6)] : [])]);
      const opts = [...set].sort().reverse().map((m) => h('option', { value: `month:${m}` }, m === thisMonth ? `This month (${fmtMonth(m)})` : fmtMonth(m)));
      const years = [...new Set([...set].map((m) => m.slice(0, 4)))].sort().reverse();
      periodSel.replaceChildren(h('optgroup', { label: 'Month' }, ...opts),
        h('optgroup', { label: 'Whole year' }, ...years.map((y) => h('option', { value: `year:${y}` }, `Year ${y}`))),
        h('option', { value: 'all' }, 'All time'));
      if (![...periodSel.options].some((o) => o.value === f.period)) f.period = 'all';
      periodSel.value = f.period;
    }
    const range = () => (f.period.startsWith('month:') ? { from: `${f.period.slice(6)}-01`, to: monthEnd(f.period.slice(6)) }
      : f.period.startsWith('year:') ? { from: `${f.period.slice(5)}-01-01`, to: `${f.period.slice(5)}-12-31` } : {});
    const query = (extra = {}) => {
      const p = new URLSearchParams();
      if (f.fund !== 'all') p.set('fund', f.fund);
      const r = range();
      if (r.from) { p.set('from', r.from); p.set('to', r.to); }
      for (const [k, v] of Object.entries(extra)) if (v) p.set(k, v);
      return p.toString();
    };
    const exportAs = (format) => { download(`/api/expenses/export?${query({ format })}`); toast(`Downloading expenses (${{ csv: 'CSV', xlsx: 'Excel', pdf: 'PDF' }[format]})…`); };

    async function load() {
      body.replaceChildren(loading());
      let r;
      try { r = await get(`/expenses?${query({ category: f.category, q: f.q })}`); } catch (err) { body.replaceChildren(); toastError(err); return; }
      meta = { ...meta, funds: r.funds };
      fillFundSelect(r.funds);
      fillPeriodSelect(r.months);
      body.replaceChildren();
      if (!r.funds.length || !r.funds.some((x) => x.count)) {
        body.append(h('div', { class: 'card' }, emptyState({
          iconName: 'wallet', title: 'No expenses yet',
          text: canEdit ? 'Add your first expense, or import your petty cash Excel sheet. Opsly reads tables with Date, Details, Expense, Cash Received and Balance columns.' : 'Nothing has been added yet.',
          action: canEdit ? { label: 'Import Excel', icon: 'upload', onClick: () => importDialog() } : null,
        })));
        return;
      }
      const t = r.totals;
      const selectedFunds = f.fund === 'all' ? r.funds : r.funds.filter((x) => String(x.id) === String(f.fund));
      const balanceNow = selectedFunds.reduce((a, x) => a + x.balance, 0);
      const isYear = f.period.startsWith('year:');
      const periodName = f.period === 'all' ? 'All time' : isYear ? `Year ${f.period.slice(5)}` : fmtMonth(f.period.slice(6));
      // Native append() would print a skipped (null) section as the text "null", so drop those first.
      body.append(...[
        h('div', { class: 'grid-stats xp-tiles' },
          tile('Balance now', fmtMoney(balanceNow), f.fund === 'all' ? `${selectedFunds.length} fund${selectedFunds.length === 1 ? '' : 's'}` : selectedFunds[0]?.name, balanceNow < 0 ? 'attention' : 'brand', balanceNow < 0 ? 'Overspent: more was paid out than came in.' : null),
          f.period === 'all' ? null : tile('Opening balance', fmtMoney(t.openingBalance), `start of ${isYear ? 'the year' : fmtMonth(f.period.slice(6))}`, t.openingBalance < 0 ? 'attention' : ''),
          tile('Received', fmtMoney(t.received), periodName),
          tile('Spent', fmtMoney(t.spent), `${periodName} · ${t.count} entr${t.count === 1 ? 'y' : 'ies'}`),
          f.period === 'all' ? null : tile('Closing balance', fmtMoney(t.closingBalance), `end of ${isYear ? 'the year' : fmtMonth(f.period.slice(6))}`, t.closingBalance < 0 ? 'attention' : '')),
        f.fund === 'all' && r.funds.length > 1 ? h('div', { class: 'xp-funds', 'data-testid': 'xp-funds' }, r.funds.map((x) => h('button', {
          class: `card xp-fund ${x.balance < 0 ? 'negative' : ''}`, type: 'button', 'aria-label': `${x.name}: balance ${fmtMoney(x.balance)}. Show only this fund`,
          onclick: () => { f.fund = String(x.id); store.set('xpFund', f.fund); load(); },
        }, h('span', { class: 'xp-fund-name' }, icon('wallet'), x.name), h('b', {}, fmtMoney(x.balance)), h('span', { class: 'muted small' }, `${x.count} entries`)))) : null,
        h('div', { class: 'report-grid' },
          h('section', { class: 'card card-pad report-card', 'data-testid': 'xp-chart-category' }, h('h2', {}, `Spent by category · ${periodName}`),
            hbarChart({ rows: r.byCategory, value: (g) => g.amount, label: (g) => catLabel[g.category] ?? g.category, format: fmtMoney, caption: `Money spent by category, ${periodName}`, valueName: 'Spent' })),
          h('section', { class: 'card card-pad report-card', 'data-testid': 'xp-chart-month' }, h('h2', {}, isYear ? `Spent and received per month · ${periodName}` : 'Spent and received per month'),
            (isYear ? r.periodMonths : r.byMonth).length ? groupedChart({
              items: isYear ? r.periodMonths : r.byMonth, series: [{ key: 'spent', label: 'Spent' }, { key: 'received', label: 'Received' }],
              xLabel: (m) => fmtMonthShort(m.month), title: (m) => fmtMonth(m.month), format: fmtMoney, tick: fmtCompact, caption: 'Money spent and received per month', firstColumn: 'Month',
            }) : h('p', { class: 'muted small' }, 'Nothing yet.'))),
        r.statement?.length ? statementTable(r.statement, periodName) : null,
        r.byYear?.length ? yearTable(r.byYear) : null,
        entryList(r)].filter(Boolean));
    }

    // Yearly summary: every year's totals; choosing a year opens it.
    function yearTable(rows) {
      return h('section', { class: 'card card-pad', 'data-testid': 'xp-years' }, h('h2', {}, 'Yearly summary'),
        h('div', { class: 'table-wrap' }, h('table', { class: 'table report-table' },
          h('thead', {}, h('tr', {}, ['Year', 'Spent', 'Received', 'Difference', 'Entries'].map((c, i) => h('th', { scope: 'col', class: i ? 'num-cell' : '' }, c)))),
          h('tbody', {}, rows.map((y) => h('tr', { 'data-year': y.year },
            h('td', {}, h('button', { class: 'link-like', type: 'button', onclick: () => { f.period = `year:${y.year}`; store.set('xpPeriod', f.period); load(); } }, y.year)),
            h('td', { class: 'num-cell' }, fmtMoney(y.spent)), h('td', { class: 'num-cell' }, fmtMoney(y.received)),
            h('td', { class: 'num-cell' }, fmtMoney(y.received - y.spent)), h('td', { class: 'num-cell' }, String(y.count))))))));
    }

    // Monthly balances: opening, money in, money out and closing for each month (newest first).
    // Each month's opening is the previous month's closing. Choosing a month opens it.
    let statementAll = false;
    function statementTable(rows, periodName) {
      const newest = rows.slice().reverse();
      const shown = statementAll ? newest : newest.slice(0, 12);
      const money = (v) => h('td', { class: `num-cell ${v < 0 ? 'xp-negative' : ''}` }, fmtMoney(v));
      const section = h('section', { class: 'card card-pad', 'data-testid': 'xp-statement' },
        h('h2', {}, f.period === 'all' ? 'Monthly balances' : `Monthly balances · ${periodName}`),
        h('p', { class: 'muted small' }, 'Opening balance is the cash at the start of the month (last month\'s closing balance). Closing balance = opening + received − spent.'),
        h('div', { class: 'table-wrap' }, h('table', { class: 'table report-table' },
          h('thead', {}, h('tr', {}, ['Month', 'Opening balance', 'Received', 'Spent', 'Closing balance'].map((c, i) => h('th', { scope: 'col', class: i ? 'num-cell' : '' }, c)))),
          h('tbody', {}, shown.map((m) => h('tr', { 'data-month': m.month },
            h('td', {}, h('button', { class: 'link-like', type: 'button', onclick: () => { f.period = `month:${m.month}`; store.set('xpPeriod', f.period); load(); } }, fmtMonth(m.month))),
            money(m.opening), h('td', { class: 'num-cell' }, fmtMoney(m.received)), h('td', { class: 'num-cell' }, fmtMoney(m.spent)), h('td', { class: 'num-cell' }, h('b', {}, fmtMoney(m.closing)))))))));
      if (newest.length > 12 && !statementAll) {
        section.append(h('button', { class: 'btn btn-sm btn-outline', type: 'button', onclick: () => { statementAll = true; section.replaceWith(statementTable(rows, periodName)); } }, `Show all ${newest.length} months`));
      }
      return section;
    }

    function tile(label, value, sub, cls = '', note = null) {
      return h('div', { class: `card stat ${cls}`, 'data-testid': `xp-${label.toLowerCase().replace(/[^a-z]+/g, '-')}` },
        h('span', { class: 'lbl' }, label), h('span', { class: 'num' }, value), sub ? h('span', { class: 'muted small' }, sub) : null,
        note ? h('span', { class: 'small xp-note' }, icon('alert'), note) : null);
    }

    function entryList(r) {
      const t = r.totals;
      const filtered = f.category || f.q;
      const list = h('div', { class: 'xp-list', role: 'list', 'data-testid': 'xp-list' });
      if (!r.entries.length) list.append(h('p', { class: 'muted xp-empty' }, filtered ? 'No entries match these filters.' : 'No entries in this period.'));
      let lastDate = null;
      for (const e of r.entries) {
        if (e.date !== lastDate) { list.append(h('div', { class: 'xp-day', role: 'presentation' }, fmtDay(e.date))); lastDate = e.date; }
        const spent = e.kind === 'expense';
        list.append(h('button', {
          class: `xp-row ${spent ? 'spent' : 'received'}`, type: 'button', role: 'listitem', 'data-entry': e.id,
          'aria-label': `${spent ? 'Spent' : 'Received'} ${fmtMoney(e.amount)}: ${e.details}, ${fmtDay(e.date)}. Balance after: ${fmtMoney(e.balance)}`,
          onclick: () => editor(e),
        },
        h('span', { class: `xp-icon ${spent ? '' : 'in'}`, 'aria-hidden': 'true' }, icon(spent ? 'arrowUp' : 'arrowDown')),
        h('span', { class: 'xp-main' },
          h('span', { class: 'xp-details' }, e.details),
          h('span', { class: 'xp-meta' },
            spent ? h('span', { class: 'chip' }, catLabel[e.category] ?? e.category) : h('span', { class: 'chip chip-accent' }, 'Cash received'),
            f.fund === 'all' ? h('span', { class: 'muted small' }, e.fund_name) : null,
            e.quantity ? h('span', { class: 'muted small' }, `Qty ${e.quantity}`) : null,
            e.vendor ? h('span', { class: 'muted small' }, e.vendor) : null,
            e.receipts ? h('span', { class: 'muted small xp-clip', title: `${e.receipts} receipt(s)` }, icon('paperclip'), String(e.receipts)) : null)),
        h('span', { class: 'xp-amounts' },
          h('span', { class: `xp-amount ${spent ? '' : 'in'}` }, `${spent ? '−' : '+'}${fmtMoney(e.amount).replace('−', '')}`),
          h('span', { class: `xp-balance ${e.balance < 0 ? 'neg' : ''}` }, `Balance ${fmtMoney(e.balance)}`))));
      }
      return h('section', { class: 'card xp-card' },
        h('div', { class: 'xp-card-head' },
          h('h2', {}, filtered ? `${t.shownCount} matching entries` : 'Entries'),
          h('span', { class: 'muted small' }, filtered ? `Spent ${fmtMoney(t.shownSpent)} · Received ${fmtMoney(t.shownReceived)}` : f.period === 'all' ? '' : `Opening balance ${fmtMoney(t.openingBalance)}`),
          canEdit ? h('button', { class: 'btn btn-ghost btn-sm', type: 'button', 'data-testid': 'xp-removed', onclick: () => removedDialog() }, icon('undo'), 'Removed entries') : null),
        list, r.truncated ? h('p', { class: 'muted small xp-empty' }, 'Showing the latest 2,000 entries. Choose a month to see older ones.') : null);
    }

    // ---------- add / edit ----------
    async function editor(entry) {
      const isNew = !entry.id;
      let current = entry;
      let detail = null;
      if (!isNew) {
        try { detail = await get(`/expenses/${entry.id}`); current = detail.entry; } catch (err) { toastError(err); return; }
      }
      let kind = current.kind;
      const kindBtns = ['expense', 'received'].map((k) => h('button', { type: 'button', 'aria-pressed': String(k === kind), 'data-kind': k,
        onclick: () => { kind = k; kindBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.kind === kind))); catWrap.hidden = kind !== 'expense'; } },
      k === 'expense' ? 'Spent' : 'Received'));
      const fundIn = h('select', { class: 'select', name: 'fund_id', required: true },
        meta.funds.map((x) => h('option', { value: String(x.id) }, x.name)),
        h('option', { value: '__new' }, '+ New fund…'));
      fundIn.value = String(current.fund_id ?? (f.fund !== 'all' ? f.fund : meta.funds[0]?.id ?? '__new'));
      if (!meta.funds.length) fundIn.value = '__new';
      const newFund = h('input', { class: 'input', name: 'new_fund', placeholder: 'e.g. Office petty cash', maxlength: 60 });
      const newFundWrap = field('New fund name', newFund);
      newFundWrap.hidden = fundIn.value !== '__new';
      fundIn.addEventListener('change', () => { newFundWrap.hidden = fundIn.value !== '__new'; if (!newFundWrap.hidden) newFund.focus(); });
      const dateIn = h('input', { class: 'input', type: 'date', name: 'date', required: true, value: current.date ?? localDateStr() });
      const amountIn = h('input', { class: 'input', type: 'number', name: 'amount', min: '0.01', step: '0.01', inputmode: 'decimal', required: true, value: current.amount ?? '', placeholder: '0' });
      const detailsIn = h('input', { class: 'input', name: 'details', maxlength: 300, required: true, value: current.details ?? '', placeholder: kind === 'expense' ? 'e.g. Printer toner for 2nd floor' : 'e.g. Monthly top-up from accounts' });
      const catIn = h('select', { class: 'select', name: 'category' }, meta.categories.map((c) => h('option', { value: c.value }, c.label)));
      catIn.value = current.category ?? 'other';
      const catWrap = field('Category', catIn);
      catWrap.hidden = kind !== 'expense';
      const qtyIn = h('input', { class: 'input', name: 'quantity', maxlength: 40, value: current.quantity ?? '', placeholder: 'e.g. 4 or 2 kg' });
      const vendorIn = h('input', { class: 'input', name: 'vendor', maxlength: 120, value: current.vendor ?? '', placeholder: 'Shop or person' });
      const methodIn = h('select', { class: 'select', name: 'method' }, Object.entries(METHOD_LABEL).map(([v, l]) => h('option', { value: v }, l)));
      methodIn.value = current.method ?? '';
      const noteIn = h('textarea', { class: 'textarea', name: 'note', rows: 2, maxlength: 1000 }, current.note ?? '');
      // Receipts sit right under Details, where people look, not below the note at the bottom.
      const pending = isNew && canEdit ? pendingReceipts() : null;
      const receiptsEl = pending ? pending.el : !isNew ? receiptsBox(current, detail) : null;
      const form = h('form', { class: 'form-grid xp-form', novalidate: true },
        h('div', { class: 'field full' }, h('span', { class: 'label' }, 'Type'), h('div', { class: 'segmented', role: 'group', 'aria-label': 'Type' }, kindBtns)),
        field('Amount (Rs)', amountIn), field('Date', dateIn),
        h('div', { class: 'full' }, field('Details', detailsIn)),
        receiptsEl ? h('div', { class: 'full xp-receipts-field' }, receiptsEl) : null,
        field('Fund', fundIn), catWrap, h('div', { class: 'full' }, newFundWrap),
        field('Quantity', qtyIn), field('Vendor / paid to', vendorIn),
        field('Paid via', methodIn), h('div', { class: 'full' }, field('Note', noteIn)));
      form.addEventListener('submit', (e) => { e.preventDefault(); save(); });
      if (!canEdit) {
        form.querySelectorAll('input, select, textarea, button').forEach((x) => { x.disabled = true; });
        if (current.fund_id && !meta.funds.some((x) => x.id === current.fund_id)) fundIn.prepend(h('option', { value: String(current.fund_id) }, current.fund_name ?? 'Fund'));
        fundIn.value = String(current.fund_id);
      }

      const extras = h('div', {});
      if (!isNew) {
        extras.append(historyBox(detail.history));
        if (current.source && current.source !== 'manual') extras.prepend(h('p', { class: 'muted small' }, `Imported from ${current.source}`));
      }
      const saveBtn = h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'xp-save', onclick: () => save() }, icon('check'), isNew ? 'Add' : 'Save');
      const m = modal({
        title: isNew ? (kind === 'expense' ? 'Add expense' : 'Cash received') : canEdit ? 'Edit entry' : 'Entry details', label: 'expense-editor',
        body: [form, extras],
        footer: !canEdit ? [h('button', { class: 'btn btn-primary', type: 'button', onclick: () => m.close() }, 'Close')] : [
          !isNew ? h('button', { class: 'btn btn-ghost xp-delete', type: 'button', 'data-testid': 'xp-delete', onclick: () => remove() }, icon('trash'), 'Delete') : null,
          h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => m.close() }, 'Cancel'), saveBtn],
      });
      if (canEdit) setTimeout(() => (isNew ? amountIn : detailsIn).focus(), 0);

      async function save() {
        [amountIn, dateIn, detailsIn, newFund].forEach((x) => setFieldError(x, null));
        let fundId = fundIn.value;
        const body = {
          kind, date: dateIn.value, details: detailsIn.value.trim(), amount: Number(amountIn.value),
          category: kind === 'expense' ? catIn.value : 'other', quantity: qtyIn.value, vendor: vendorIn.value, method: methodIn.value, note: noteIn.value,
        };
        let bad = false;
        if (!(body.amount > 0)) { setFieldError(amountIn, 'Enter an amount above 0.'); bad = true; }
        if (!body.date) { setFieldError(dateIn, 'Pick a date.'); bad = true; }
        if (!body.details) { setFieldError(detailsIn, 'Write what the money was for.'); bad = true; }
        if (fundId === '__new' && !newFund.value.trim()) { setFieldError(newFund, 'Give the new fund a name.'); bad = true; }
        if (bad) { form.querySelector('[aria-invalid="true"]')?.focus(); return; }
        saveBtn.disabled = true;
        try {
          if (fundId === '__new') {
            const r = await post('/expense-funds', { name: newFund.value.trim() });
            fundId = r.fund.id;
          }
          body.fund_id = Number(fundId);
          if (isNew) {
            const created = (await post('/expenses', body)).entry;
            current = created; // a retry after a failed receipt must not add the entry twice
            const failed = pending ? await pending.upload(created.id, (t) => { saveBtn.textContent = t; }) : [];
            m.close();
            if (failed.length) toast(`Entry added, but ${failed.length === 1 ? `the receipt ${failed[0]}` : `${failed.length} receipts`} could not be uploaded. Open the entry and press "Add receipt" to try again.`, { type: 'error' });
            else toast(`${kind === 'expense' ? 'Expense' : 'Cash received'} added${pending?.count() ? ` with ${pending.count()} receipt${pending.count() === 1 ? '' : 's'}` : ''}.`, { type: 'success' });
            load();
            return;
          }
          await patch(`/expenses/${current.id}`, { ...body, version: current.version });
          m.close();
          toast('Saved.', { type: 'success' });
          load();
        } catch (err) {
          saveBtn.disabled = false;
          if (err.status === 409 && !isNew) {
            toast(err.message, { type: 'error', action: { label: 'Reload', icon: 'undo', fn: () => { m.close(); editor({ id: current.id }); } } });
            return;
          }
          const errs = err.data?.errors ?? {};
          const map = { amount: amountIn, date: dateIn, details: detailsIn };
          let shown = false;
          for (const [k, msg] of Object.entries(errs)) if (map[k]) { setFieldError(map[k], msg); shown = true; }
          if (!shown) toastError(err);
        }
      }
      async function remove() {
        try {
          await del(`/expenses/${current.id}`);
          m.close();
          load();
          toast(`Removed "${current.details}".`, { action: { label: 'Undo', icon: 'undo', fn: async () => { await post(`/expenses/${current.id}/restore`); toast('Restored.', { type: 'success' }); load(); } } });
        } catch (err) { toastError(err); }
      }
    }

    /** Receipts picked while adding a new entry: kept in the browser, uploaded right after the entry is saved. */
    function pendingReceipts() {
      let files = [];
      const ul = h('ul', { class: 'file-list xp-receipts', 'data-testid': 'xp-pending-receipts' });
      const draw = () => {
        ul.replaceChildren(...files.map((p) => h('li', { 'data-file': p.file.name },
          p.thumb ? h('img', { class: 'xp-thumb', src: p.thumb, alt: '' }) : h('span', { class: 'file-icon' }, icon(p.file.type.startsWith('image/') ? 'image' : 'file')),
          h('span', { class: 'file-meta' }, h('span', { class: 'file-name' }, p.file.name), h('span', { class: 'muted small' }, `${fmtBytes(p.file.size)} · uploads on Add`)),
          h('button', { class: 'btn btn-ghost btn-icon btn-sm', type: 'button', 'aria-label': `Remove ${p.file.name}`, onclick: () => { files = files.filter((x) => x !== p); draw(); } }, icon('trash')))));
        if (!files.length) ul.append(h('li', { class: 'file-empty muted small' }, 'Optional: add a photo of the bill or receipt (JPG, PNG or PDF).'));
      };
      const add = async (list) => {
        for (const raw of list) {
          if (files.length >= MAX_RECEIPTS) { toast(`At most ${MAX_RECEIPTS} receipts per entry.`, { type: 'error' }); break; }
          if (!/\.(png|jpe?g|gif|webp|pdf)$/i.test(raw.name) && !/^image\/(png|jpeg|gif|webp)$/.test(raw.type)) { toast(`${raw.name}: only photos (JPG, PNG, GIF, WebP) or PDF.`, { type: 'error' }); continue; }
          const file = await shrinkImage(raw);
          if (file.size > MAX_RECEIPT_MB * 1024 * 1024) { toast(`${raw.name} is larger than ${MAX_RECEIPT_MB} MB.`, { type: 'error' }); continue; }
          files.push({ file, thumb: await thumbnail(file) });
        }
        draw();
      };
      draw();
      return {
        count: () => files.length,
        el: h('div', { class: 'xp-section' }, h('div', { class: 'xp-section-head' }, h('h3', {}, 'Receipt photos')), h('div', { class: 'xp-pick-row' }, receiptPickers(add)), ul),
        async upload(id, progress) {
          const failed = [];
          for (const [i, p] of files.entries()) {
            progress(`Uploading ${i + 1} of ${files.length}…`);
            try { await post(`/expenses/${id}/receipts`, { filename: p.file.name, data: await readBase64(p.file) }); } catch { failed.push(p.file.name); }
          }
          return failed;
        },
      };
    }

    function receiptsBox(entry, detail) {
      let list = detail.receipts.slice();
      const ul = h('ul', { class: 'file-list xp-receipts', 'data-testid': 'xp-receipts' });
      const status = h('span', { class: 'muted small', role: 'status', 'aria-live': 'polite' });
      const draw = () => {
        ul.replaceChildren(...list.map((r) => h('li', { 'data-file': r.filename },
          h('span', { class: 'file-icon' }, icon(r.image ? 'image' : 'file')),
          h('span', { class: 'file-meta' }, h('a', { class: 'file-name', href: `/api/expense-receipts/${r.id}?inline=1`, target: '_blank', rel: 'noopener' }, r.filename),
            h('span', { class: 'muted small' }, `${fmtBytes(r.size)} · ${r.user_name ?? ''} · ${timeAgo(r.created_at)}`)),
          !canEdit ? null : h('button', { class: 'btn btn-ghost btn-icon btn-sm', type: 'button', 'aria-label': `Remove ${r.filename}`, onclick: async () => {
            try {
              await del(`/expense-receipts/${r.id}`);
              list = list.filter((x) => x.id !== r.id); draw(); load();
              toast(`Removed ${r.filename}.`, { action: { label: 'Undo', icon: 'undo', fn: async () => { const x = await post(`/expense-receipts/${r.id}/restore`); list.push(x.receipt); draw(); load(); } } });
            } catch (err) { toastError(err); }
          } }, icon('trash')))));
        if (!list.length) ul.append(h('li', { class: 'file-empty muted small' }, canEdit ? 'No receipt yet. Add a photo or PDF of the bill.' : 'No receipt.'));
      };
      const addFiles = async (picked) => {
        for (const raw of picked) {
          const file = await shrinkImage(raw);
          if (file.size > MAX_RECEIPT_MB * 1024 * 1024) { toast(`${file.name} is larger than ${MAX_RECEIPT_MB} MB.`, { type: 'error' }); continue; }
          status.textContent = `Uploading ${file.name}…`;
          try {
            const r = await post(`/expenses/${entry.id}/receipts`, { filename: file.name, data: await readBase64(file) });
            list.push(r.receipt); draw();
          } catch (err) { toastError(err); }
        }
        status.textContent = ''; load();
      };
      draw();
      return h('div', { class: 'xp-section' },
        h('div', { class: 'xp-section-head' }, h('h3', {}, 'Receipts'), status),
        canEdit ? h('div', { class: 'xp-pick-row' }, receiptPickers(addFiles)) : null,
        ul);
    }

    function historyBox(items) {
      const label = { created: 'added this', updated: 'changed', removed: 'removed this', restored: 'restored this', imported: 'imported this', receipt_added: 'added a receipt', receipt_removed: 'removed a receipt', receipt_restored: 'restored a receipt' };
      const fieldName = { amount: 'amount', date: 'date', details: 'details', category: 'category', kind: 'type', fund_id: 'fund', quantity: 'quantity', vendor: 'vendor', method: 'paid via', note: 'note' };
      const show = (k, v) => (k === 'amount' ? fmtMoney(v) : k === 'category' ? catLabel[v] ?? v : k === 'fund_id' ? meta.funds.find((x) => x.id === v)?.name ?? v : k === 'kind' ? (v === 'expense' ? 'Spent' : 'Received') : v === '' ? '(empty)' : String(v));
      return h('details', { class: 'xp-section xp-history', 'data-testid': 'xp-history' },
        h('summary', {}, `History (${items.length})`),
        h('ul', { class: 'xp-history-list' }, items.map((it) => h('li', {},
          h('b', {}, it.user_name ?? 'Someone'), ` ${label[it.action] ?? it.action}`,
          it.action === 'updated' ? h('span', {}, ': ', Object.entries(it.changes).map(([k, [a, b]]) => `${fieldName[k] ?? k} ${show(k, a)} → ${show(k, b)}`).join('; ')) : null,
          it.action === 'imported' ? h('span', { class: 'muted' }, ` from ${it.changes.file}`) : null,
          it.changes?.file && it.action.startsWith('receipt') ? h('span', {}, ` (${it.changes.file})`) : null,
          h('span', { class: 'muted small' }, ` · ${fmtDateTime(it.created_at)}`)))));
    }

    // ---------- removed entries ----------
    async function removedDialog() {
      let r;
      try { r = await get('/expenses?removed=1'); } catch (err) { toastError(err); return; }
      const ul = h('ul', { class: 'xp-removed-list' });
      const draw = () => {
        ul.replaceChildren(...r.removed.map((e) => h('li', {},
          h('span', {}, h('b', {}, e.details), h('span', { class: 'muted small' }, ` · ${fmtDay(e.date)} · ${e.fund_name} · ${e.kind === 'expense' ? 'spent' : 'received'} ${fmtMoney(e.amount)}`)),
          h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: async () => {
            try { await post(`/expenses/${e.id}/restore`); r.removed = r.removed.filter((x) => x.id !== e.id); draw(); load(); toast('Restored.', { type: 'success' }); } catch (err) { toastError(err); }
          } }, icon('undo'), 'Restore'))));
        if (!r.removed.length) ul.append(h('li', { class: 'muted' }, 'Nothing has been removed.'));
      };
      draw();
      modal({ title: 'Removed entries', label: 'xp-removed', body: [h('p', { class: 'muted small' }, 'Removed entries are kept, so you can bring them back at any time.'), ul] });
    }

    // ---------- funds ----------
    function fundsDialog() {
      const list = h('div', { class: 'xp-fund-edit' });
      const draw = () => list.replaceChildren(...meta.funds.map((x) => {
        const inp = h('input', { class: 'input', value: x.name, maxlength: 60, 'aria-label': `Name of fund ${x.name}` });
        return h('div', { class: 'row-gap' }, inp, h('span', { class: 'muted small' }, fmtMoney(x.balance)),
          h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: async () => {
            try { await patch(`/expense-funds/${x.id}`, { name: inp.value }); toast('Fund renamed.', { type: 'success' }); load(); } catch (err) { toastError(err); }
          } }, 'Rename'));
      }));
      const newIn = h('input', { class: 'input', placeholder: 'New fund name', maxlength: 60, 'aria-label': 'New fund name' });
      draw();
      modal({
        title: 'Funds', label: 'xp-funds',
        body: [h('p', { class: 'muted small' }, 'A fund is a pot of cash with its own balance, like "Office petty cash" or "Lunch fund".'), list,
          h('div', { class: 'row-gap xp-new-fund' }, newIn, h('button', { class: 'btn btn-primary btn-sm', type: 'button', onclick: async () => {
            try { const r = await post('/expense-funds', { name: newIn.value }); meta.funds.push(r.fund); newIn.value = ''; draw(); load(); toast('Fund added.', { type: 'success' }); } catch (err) { toastError(err); }
          } }, icon('plus'), 'Add fund'))],
      });
    }

    // ---------- import ----------
    function importDialog() {
      const input = h('input', { type: 'file', accept: '.xlsx,.xlsm,.xls,.ods,.csv,.tsv,.txt,.html,.htm', hidden: true, 'data-testid': 'xp-import-file' });
      const area = h('div', { class: 'xp-import' });
      let file = null; let data = null; let preview = null;
      const pick = h('button', { class: 'btn btn-outline file-drop xp-pick', type: 'button', onclick: () => input.click() },
        icon('upload'), h('span', {}, h('b', {}, 'Choose an Excel or CSV file'), h('span', { class: 'muted small' }, 'Your monthly petty cash sheets work as they are. Up to 10 MB.')));
      const go = h('button', { class: 'btn btn-primary', type: 'button', disabled: true, 'data-testid': 'xp-import-go', onclick: () => commit() }, icon('check'), 'Import');
      input.addEventListener('change', async () => {
        file = input.files[0];
        if (!file) return;
        if (file.size > 10 * 1024 * 1024) { toast('The file is larger than 10 MB.', { type: 'error' }); return; }
        data = await readBase64(file);
        await refresh();
      });
      const mapping = () => preview.tables.map((t) => ({ table: t.index, fund: t.fund, include: !!t.fund }));
      async function refresh(withMapping = false) {
        area.replaceChildren(loading());
        go.disabled = true;
        try { preview = await post('/expenses/import/preview', { filename: file.name, data, ...(withMapping ? { mapping: mapping() } : {}) }); } catch (err) { area.replaceChildren(h('p', { class: 'field-error', role: 'alert' }, icon('alert'), err.message)); return; }
        drawPreview();
      }
      function drawPreview() {
        const p = preview;
        const fundNames = [...new Set([...p.funds.map((x) => x.name), ...p.tables.map((t) => t.suggestedFund)])];
        const rows = p.tables.map((t) => {
          const sel = h('select', { class: 'select', 'aria-label': `Fund for ${t.title}`, 'data-testid': 'xp-import-fund' },
            fundNames.map((n) => h('option', { value: n }, p.funds.some((x) => x.name.toLowerCase() === n.toLowerCase()) ? n : `${n} (new fund)`)),
            h('option', { value: '' }, "Don't import this table"));
          sel.value = t.fund;
          sel.addEventListener('change', () => { t.fund = sel.value; refresh(true); });
          return h('div', { class: 'card xp-import-table', 'data-testid': 'xp-import-table' },
            h('div', { class: 'xp-import-title' }, h('b', {}, t.title), h('span', { class: 'muted small' }, t.sheet !== t.title ? `Sheet "${t.sheet}" · ` : '', t.firstDate ? `${fmtDay(t.firstDate)} – ${fmtDay(t.lastDate ?? t.firstDate)}` : '')),
            h('div', { class: 'row-gap small' },
              h('span', {}, `${t.expenses} spent (${fmtMoney(t.totals.spent)})`), h('span', {}, `${t.received} received (${fmtMoney(t.totals.received)})`),
              t.balanceCheck.checked ? (t.balanceCheck.ok
                ? h('span', { class: 'chip chip-accent' }, icon('check'), `Balance matches your sheet: ${fmtMoney(t.balanceCheck.finalBalance)}`)
                : h('span', { class: 'chip chip-strong' }, icon('alert'), `Balance differs from the sheet at row ${t.balanceCheck.mismatch.row}`)) : null),
            h('div', { class: 'row-gap' }, h('label', { class: 'small' }, 'Put into', sel),
              t.fund ? h('span', { class: 'small' }, h('b', {}, `${t.newCount} new`), t.duplicates ? ` · ${t.duplicates} already in Opsly (skipped)` : '') : null),
            t.skipped.length ? h('details', { class: 'small' }, h('summary', {}, `${t.skipped.length} row(s) not imported`),
              h('ul', {}, t.skipped.map((s) => h('li', {}, `Row ${s.row}: ${s.reason}${s.text ? ` (${s.text})` : ''}`)))) : null);
        });
        const adj = p.adjustments.length ? h('div', { class: 'card xp-import-adj' }, icon('alert'),
          h('span', {}, h('b', {}, `${p.adjustments.length} opening balance adjustment(s). `),
            'A sheet starts with a balance that is not in Opsly yet (for example, you are importing December without November). ',
            'One entry per case is added so the balance matches your sheet: ',
            p.adjustments.map((a) => `${a.fund} ${a.date}: ${a.kind === 'expense' ? '−' : '+'}${fmtMoney(a.amount)}`).join('; '), '.')) : null;
        area.replaceChildren(
          h('p', { class: 'small' }, h('b', {}, file.name), ` · ${p.tables.length} table(s) found. Check the fund for each table, then import.`),
          ...rows, adj,
          h('p', { class: 'small', 'data-testid': 'xp-import-summary' }, h('b', {}, `${p.addCount} entries will be added`), p.duplicateCount ? `, ${p.duplicateCount} already in Opsly will be skipped` : '', '. Nothing is changed or deleted.'));
        go.disabled = !p.addCount;
        go.replaceChildren(icon('check'), p.addCount ? `Import ${p.addCount} entries` : 'Nothing new to import');
      }
      async function commit() {
        go.disabled = true;
        try {
          const r = await post('/expenses/import/commit', { filename: file.name, data, mapping: mapping() });
          m.close();
          toast(`Imported ${r.added} entries${r.duplicates ? ` (${r.duplicates} were already in Opsly)` : ''}.`, { type: 'success' });
          f.period = 'all'; store.set('xpPeriod', 'all');
          load();
        } catch (err) { go.disabled = false; toastError(err); }
      }
      const m = modal({
        title: 'Import expenses', label: 'xp-import',
        body: [pick, input, area,
          h('details', { class: 'small xp-help' }, h('summary', {}, 'What can I import?'),
            h('p', {}, 'Excel (.xlsx or old .xls), OpenDocument (.ods), CSV, TSV, a text table or an HTML table, with a heading row: Date, Details, Quantity (optional), Expense, Cash Received, Balance (optional). Several tables on one sheet, and several sheets, are all read.'),
            h('p', {}, '"Balance" rows that only carry the balance forward are not counted as money. Total rows and rows without a date are listed and skipped. Importing the same file twice adds nothing the second time.'))],
        footer: [h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => m.close() }, 'Cancel'), go],
      });
    }

    await load();
  },
};
