// Expenses (petty cash): categories, money helpers and a reader for "cash book" spreadsheets.
// A cash book table has a header row with Date, Details, (Quantity), Expense, Cash Received, Balance.
// A sheet may hold several tables side by side, each with its own title in the row above the header.
// Everything here is pure (no database), so it is easy to test.
import { excelSerialToDate } from './xlsx.js';
import { parseDate } from './importer.js';

export const EXPENSE_CATEGORIES = [
  { value: 'meals', label: 'Meals & lunch' },
  { value: 'kitchen', label: 'Kitchen & grocery' },
  { value: 'internet', label: 'Internet & phone' },
  { value: 'bills', label: 'Bills, rent & utilities' },
  { value: 'electrical', label: 'Electrical & repairs' },
  { value: 'equipment', label: 'Furniture & equipment' },
  { value: 'cleaning', label: 'Cleaning & supplies' },
  { value: 'transport', label: 'Transport & delivery' },
  { value: 'software', label: 'Software & subscriptions' },
  { value: 'labour', label: 'Labour & services' },
  { value: 'staff', label: 'Staff & team' },
  { value: 'other', label: 'Other' },
];
export const CATEGORY_VALUES = EXPENSE_CATEGORIES.map((c) => c.value);
export const PAYMENT_METHODS = ['cash', 'bank', 'card', 'mobile_wallet', 'other'];

// First match wins. Words are matched on lower-cased text; keep the more specific rules first.
const RULES = [
  ['meals', /lunch|diner|dinner|breakfast|nashta|biryani|baryani|palao|pulao|\bnaa?n\b|cold ?drink|coldrink|team meal|food|pizza|catering(?! ?r[ae]nt)/],
  ['software', /eleven ?labs|subscription|software|licen[cs]e|chatgpt|openai|adobe|canva|domain|hosting|olx/],
  ['internet', /internet|network|nayatel|wifi|wi-fi|broadband|pa?c?k?ag?e?\b.*mobile|mobile pa|pakge|pakage|package|ptcl|jazz|zong|telenor|ufone/],
  ['transport', /indrive|in drive|careem|\buber\b|bykea|rickshaw|canter|taxi|fuel|petrol|pick ?up|pikup|delivery|courier|fare|cargo|carego/],
  ['kitchen', /milk|mikl|su[gk]+ar|suger|\btea\b|coffee|coffe|water|grocery|kitchen|\bcups?\b|glass|plate|spoon|knife|biscuit|dahi|crock|dastar|besan/],
  ['cleaning', /clean|wash|tissue|harpic|harpik|acid|phenyl|farnel|wiper|waiper|sponge|dustbin|dustdin|shopper|shoper|air fresh|soap|sope|broom|tape|elfy|stamp/],
  ['electrical', /electric|electr|eletr|wire|waire|switch line|light|\bfan\b|bulb|plug|socket|repair|gpu|\bups\b|cable|\bac\b/],
  ['labour', /labou?r|labur|luber|cutting|cuting|carpenter|plumber|painter|mistri|fitting|fetting|charges/],
  ['equipment', /tp-?link|\bswitch\b(?! ?line)|router|tool ?kit|table|chair|charir|stool|furniture|printer|monitor|laptop|keyboard|mouse|\bpc\b|computer|jai ?namaz|jia namaz|head ?phone|hadphone|haedphone|handfree|hdmi|convert|\bhdd\b|\bssd\b|\btv\b|stand|satand|frame|frams|sheetz?\b|matt?ress|metris/],
  ['bills', /bill|rent|r[ae]nt|electricity|\bgas\b|utility/],
  ['staff', /cricket|team|staff|gift|party|eid|bonus|salary|advance|chapal|chappal/],
  ['kitchen', /stationery|paper|\bpens?\b|notebook|notbook|stapler|steplar|sticky|rim/],
];
/** Best-guess category from the details text. Anything in a lunch fund defaults to meals. */
export function guessCategory(details, { fundName = '' } = {}) {
  const t = String(details ?? '').toLowerCase();
  for (const [cat, re] of RULES) if (re.test(t)) return cat;
  return /lunch|meal|food/i.test(fundName) ? 'meals' : 'other';
}

/** Money is stored as whole paisa/cents (integers), so sums never pick up rounding errors. */
export const toMinor = (n) => Math.round(Number(n) * 100);
export const fromMinor = (m) => m / 100;
export const MAX_AMOUNT = 1e9; // in whole currency units

/** Parse "1,250", "Rs 1250.50", 1250 -> 1250.5; anything else -> null. */
export function parseAmount(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const s = v.replace(/^(rs\.?|pkr|\$|usd|aed|sar|£|€)\s*/i, '').replace(/[\s,]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  return Number(s);
}

const norm = (v) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const COLUMN_NAMES = {
  date: ['date', 'day'],
  details: ['details', 'detail', 'description', 'particulars', 'item', 'items', 'narration', 'expense details', 'title'],
  quantity: ['quantity', 'qty'],
  expense: ['expense', 'expenses', 'spent', 'amount spent', 'debit', 'paid', 'cash out', 'out', 'amount'],
  received: ['cash received', 'received', 'credit', 'cash in', 'in', 'deposit'],
  balance: ['balance', 'running balance'],
  category: ['category', 'type', 'head'],
  vendor: ['vendor', 'shop', 'payee', 'supplier'],
  method: ['method', 'payment method', 'paid via', 'payment'],
  note: ['note', 'notes', 'remarks', 'comment'],
};
const fieldFor = (cell) => {
  const n = norm(cell);
  for (const [f, names] of Object.entries(COLUMN_NAMES)) if (names.includes(n)) return f;
  return null;
};

/** Find the header row(s) and the tables in one sheet's rows. */
function findTables(rows) {
  const tables = [];
  for (let r = 0; r < Math.min(rows.length, 15); r += 1) {
    const row = rows[r] ?? [];
    const dateCols = row.map((c, i) => (fieldFor(c) === 'date' ? i : -1)).filter((i) => i >= 0);
    for (let k = 0; k < dateCols.length; k += 1) {
      const from = dateCols[k];
      const to = (dateCols[k + 1] ?? row.length) - 1;
      const cols = {};
      for (let c = from; c <= to; c += 1) {
        const f = fieldFor(row[c]);
        if (f && cols[f] === undefined) cols[f] = c;
        else if (cols.details !== undefined && !f && norm(row[c]) === '' && c > cols.details) break;
      }
      if (cols.details === undefined || (cols.expense === undefined && cols.received === undefined)) continue;
      // Title: the nearest non-empty text above the header, in the table's own columns.
      let title = '';
      for (let up = r - 1; up >= 0 && !title; up -= 1) {
        for (let c = from; c <= to && !title; c += 1) {
          const v = rows[up]?.[c];
          if (typeof v === 'string' && v.trim()) title = v.trim();
        }
      }
      tables.push({ headerRow: r, cols, title });
    }
    if (tables.length) break;
  }
  return tables;
}

const cellDate = (v) => {
  if (typeof v === 'number') return excelSerialToDate(v)?.date ?? null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'string' && v.trim()) return parseDate(v.trim(), { dateFormat: 'dmy' })?.date ?? null;
  return null;
};
const text = (v) => (v === null || v === undefined ? '' : String(v)).replace(/\s+/g, ' ').trim();
const isOpening = (details) => /^(opening )?balance( b\/?f| brought forward| carried forward)?$/i.test(details) || /^b\/?f$/i.test(details);

/**
 * Read cash-book tables from workbook sheets ([{ name, rows }]). Returns
 * { tables: [{ sheet, title, entries, openings, skipped, firstDate, lastDate, balanceCheck, totals }] }.
 * entries: { row, date, kind: 'expense'|'received', details, quantity, amount, category, vendor, method, note }.
 * openings: rows that only carry the balance forward ({ row, date, balance }); they are not money moving.
 */
export function readCashBook(sheets, { maxEntries = 5000 } = {}) {
  const out = [];
  let count = 0;
  for (const sheet of sheets) {
    for (const t of findTables(sheet.rows)) {
      const { cols } = t;
      const get = (row, f) => (cols[f] === undefined ? '' : row[cols[f]]);
      const entries = []; const openings = []; const skipped = [];
      let running = null; let mismatch = null; let checked = 0;
      for (let r = t.headerRow + 1; r < sheet.rows.length; r += 1) {
        const row = sheet.rows[r] ?? [];
        const rowNo = r + 1;
        const details = text(get(row, 'details'));
        const rawDate = get(row, 'date');
        const exp = parseAmount(get(row, 'expense'));
        const rec = parseAmount(get(row, 'received'));
        const bal = parseAmount(get(row, 'balance'));
        const hasMoney = (exp !== null && exp !== 0) || (rec !== null && rec !== 0);
        if (!details && text(rawDate) === '' && !hasMoney) continue; // empty, or only a carried balance
        const date = cellDate(rawDate);
        if (details && isOpening(details)) {
          const value = bal ?? rec ?? 0;
          openings.push({ row: rowNo, date, balance: value });
          running = value;
          continue;
        }
        if (!date && !details && hasMoney) { skipped.push({ row: rowNo, reason: 'Total row (not imported)', text: [exp, rec].filter((x) => x !== null).join(' / ') }); continue; }
        if (!date) { skipped.push({ row: rowNo, reason: 'No date', text: [details, get(row, 'expense'), get(row, 'received')].map(text).filter(Boolean).join(' · ') }); continue; }
        if (!hasMoney) { skipped.push({ row: rowNo, reason: 'No amount', text: details }); continue; }
        if (exp !== null && exp !== 0 && rec !== null && rec !== 0) { skipped.push({ row: rowNo, reason: 'Both spent and received on one row', text: details }); continue; }
        const amount = exp !== null && exp !== 0 ? exp : rec;
        const kind = exp !== null && exp !== 0 ? 'expense' : 'received';
        if (amount < 0 || amount > MAX_AMOUNT) { skipped.push({ row: rowNo, reason: 'Amount out of range', text: `${details} ${amount}` }); continue; }
        if (++count > maxEntries) throw new Error(`This file has more than ${maxEntries} entries. Split it into smaller files.`);
        running = (running ?? 0) + (kind === 'expense' ? -amount : amount);
        if (bal !== null) {
          checked += 1;
          if (!mismatch && Math.abs(running - bal) > 0.5) mismatch = { row: rowNo, expected: bal, computed: running };
          running = bal;
        }
        const cat = text(get(row, 'category')).toLowerCase();
        entries.push({
          row: rowNo, date, kind, details: details.slice(0, 300) || (kind === 'received' ? 'Cash received' : 'Expense'),
          quantity: text(get(row, 'quantity')).slice(0, 40), amount,
          category: kind === 'expense' ? (CATEGORY_VALUES.includes(cat) ? cat : guessCategory(details, { fundName: t.title || sheet.name })) : 'other',
          vendor: text(get(row, 'vendor')).slice(0, 120), method: text(get(row, 'method')).slice(0, 40), note: text(get(row, 'note')).slice(0, 500),
        });
      }
      if (!entries.length && !openings.length) continue;
      const dates = entries.map((e) => e.date).sort();
      out.push({
        sheet: sheet.name, title: t.title || sheet.name, entries, openings, skipped,
        firstDate: dates[0] ?? openings[0]?.date ?? null, lastDate: dates[dates.length - 1] ?? null,
        balanceCheck: { checked, ok: !mismatch, mismatch, finalBalance: running },
        totals: {
          spent: entries.filter((e) => e.kind === 'expense').reduce((a, e) => a + toMinor(e.amount), 0) / 100,
          received: entries.filter((e) => e.kind === 'received').reduce((a, e) => a + toMinor(e.amount), 0) / 100,
        },
      });
    }
  }
  return { tables: out };
}

/** Suggested fund for a table title: "Lunch Expense-November" -> "Lunch fund"; others -> "Office petty cash". */
export const suggestFund = (title) => (/lunch|meal|food|kitchen/i.test(title) ? 'Lunch fund' : 'Office petty cash');

/** Key used to spot an entry that is already in Opsly (same fund, day, type, amount and details). */
export const entryKey = (fundId, e) => [fundId, e.date, e.kind, toMinor(e.amount), norm(e.details).replace(/[^a-z0-9]+/g, '')].join('|');

const fundKey = (name) => String(name ?? '').trim().toLowerCase();

/**
 * Decide what an import will do, without touching the database.
 * tables: from readCashBook. fundFor(i) -> fund name for table i (or '' to leave that table out).
 * existing: { [fundKey]: [{ date, kind, amount, details }] } entries already in Opsly (not deleted).
 * Returns { perTable: [{ index, fund, add: [entry], duplicates: n }], adjustments: [{ fund, entry }],
 * addCount, duplicateCount }.
 * - An entry already in Opsly (same fund, day, type, amount and details) is skipped, counting
 *   repeats, so importing the same file twice adds nothing the second time.
 * - A "Balance" row carries the balance in from before. If the fund's balance at that date
 *   (what is already in Opsly plus this import) differs, one adjustment entry makes up the difference.
 */
export function planImport({ tables, fundFor, existing = {} }) {
  const seen = {};
  for (const [fk, list] of Object.entries(existing)) {
    seen[fk] = new Map();
    for (const e of list) { const k = entryKey(fk, e); seen[fk].set(k, (seen[fk].get(k) ?? 0) + 1); }
  }
  const take = (fk, e) => {
    seen[fk] ??= new Map();
    const k = entryKey(fk, e);
    const n = seen[fk].get(k) ?? 0;
    if (n > 0) { seen[fk].set(k, n - 1); return false; }
    return true;
  };
  const order = tables.map((t, i) => ({ t, i })).sort((a, b) => String(a.t.firstDate ?? '9999').localeCompare(String(b.t.firstDate ?? '9999')) || a.i - b.i);
  const perTable = []; const pool = {};
  for (const { t, i } of order) {
    const fund = String(fundFor(i) ?? '').trim();
    if (!fund) { perTable.push({ index: i, fund: '', add: [], duplicates: 0, skippedTable: true }); continue; }
    const fk = fundKey(fund);
    const add = []; let duplicates = 0;
    for (const e of t.entries) { if (take(fk, e)) add.push(e); else duplicates += 1; }
    pool[fk] ??= { fund, list: [...(existing[fk] ?? [])], openings: [] };
    pool[fk].list.push(...add);
    pool[fk].openings.push(...t.openings.filter((o) => o.date).map((o) => ({ ...o, title: t.title })));
    perTable.push({ index: i, fund, add, duplicates });
  }
  const adjustments = [];
  for (const [fk, p] of Object.entries(pool)) {
    for (const o of p.openings.sort((a, b) => a.date.localeCompare(b.date))) {
      const before = p.list.filter((e) => e.date < o.date)
        .reduce((a, e) => a + (e.kind === 'expense' ? -toMinor(e.amount) : toMinor(e.amount)), 0);
      const diff = toMinor(o.balance) - before;
      if (Math.abs(diff) < 50) continue; // under half a rupee: rounding, not money
      const entry = {
        date: o.date, kind: diff > 0 ? 'received' : 'expense', amount: Math.abs(diff) / 100, category: 'other', quantity: '',
        details: `Opening balance adjustment from "${o.title}"`, vendor: '', method: '', note: `The sheet starts this period with a balance of ${o.balance}. Added so Opsly shows the same balance.`,
        row: o.row, adjustment: true,
      };
      if (!take(fk, entry)) continue;
      p.list.push(entry);
      adjustments.push({ fund: p.fund, entry });
    }
  }
  perTable.sort((a, b) => a.index - b.index);
  return {
    perTable, adjustments,
    addCount: perTable.reduce((a, x) => a + x.add.length, 0) + adjustments.length,
    duplicateCount: perTable.reduce((a, x) => a + x.duplicates, 0),
  };
}
