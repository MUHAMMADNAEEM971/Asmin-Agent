// Expenses as a printable PDF: summary per fund, spending by category, then every entry with its running balance.
import { createRequire } from 'node:module';
import path from 'node:path';
import PDFDocument from 'pdfkit';

const require = createRequire(import.meta.url);
const FONT_DIR = path.join(path.dirname(require.resolve('dejavu-fonts-ttf/package.json')), 'ttf');
const BLUE = '#2432dd';
const LIME = '#5f9e14'; // the deeper lime: the bright one is too faint on paper
const INK = '#171a2c';
const MUTED = '#5b6077';

export function fmtRs(minor) {
  const n = Math.abs(minor) / 100;
  const s = n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  return `${minor < 0 ? '−' : ''}Rs ${s}`;
}

/**
 * @param {object} p
 * @param {string} p.title         e.g. "December 2026" or "All time"
 * @param {string} p.fundLabel     e.g. "All funds" or the fund name
 * @param {Array}  p.rows          ledger rows in the period (oldest first), each with fund_name, kind, amount, balance (minor units)
 * @param {Array}  p.funds         [{ name, opening, received, spent, closing }] in minor units
 * @param {Array}  p.categories    [{ label, amount }] spent per category, largest first
 * @param {(e:object)=>string} p.categoryLabel
 */
export function expensesPdf({ title, fundLabel, rows, funds, categories, categoryLabel }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 36, bufferPages: true, info: { Title: `Expenses · ${title}`, Creator: 'Opsly' } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.registerFont('body', path.join(FONT_DIR, 'DejaVuSans.ttf'));
    doc.registerFont('bold', path.join(FONT_DIR, 'DejaVuSans-Bold.ttf'));
    const left = doc.page.margins.left;
    const width = doc.page.width - left - doc.page.margins.right;
    const bottom = () => doc.page.height - doc.page.margins.bottom - 14;
    let y;

    // Header band
    doc.rect(0, 0, doc.page.width, 64).fill(BLUE);
    doc.fill('#ffffff').font('bold').fontSize(18).text('Opsly', left, 16, { lineBreak: false });
    const brandW = doc.widthOfString('Opsly');
    doc.font('body').fontSize(13).text(`Expenses · ${title}`, left + brandW + 14, 21, { lineBreak: false });
    doc.fontSize(9).text(`${fundLabel} · ${rows.length} entr${rows.length === 1 ? 'y' : 'ies'} · made ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`, left, 42);
    y = 80;

    /** Draw a table; cols: [{ h, w (fraction), v(row), align }]. Returns nothing; moves y. */
    function table(cols, items, { rowStyle, totalRow } = {}) {
      const head = () => {
        doc.rect(left, y, width, 20).fill('#eef0ff');
        let x = left;
        doc.fill(BLUE).font('bold').fontSize(8.5);
        for (const c of cols) { doc.text(c.h, x + 4, y + 6, { width: c.w * width - 8, align: c.align ?? 'left', lineBreak: false }); x += c.w * width; }
        y += 22;
      };
      head();
      const all = totalRow ? [...items, totalRow] : items;
      all.forEach((it, i) => {
        const isTotal = totalRow && i === all.length - 1;
        doc.font(isTotal ? 'bold' : 'body').fontSize(8.5);
        const cells = cols.map((c) => String(c.v(it) ?? ''));
        const hgt = Math.max(16, ...cells.map((v, j) => doc.heightOfString(v || ' ', { width: cols[j].w * width - 8 }))) + 6;
        if (y + hgt > bottom()) { doc.addPage(); y = doc.page.margins.top; head(); doc.font(isTotal ? 'bold' : 'body').fontSize(8.5); }
        if (isTotal) doc.rect(left, y - 1, width, hgt).fill('#eef0ff');
        else if (i % 2) doc.rect(left, y - 1, width, hgt).fill('#f6f7fb');
        const style = rowStyle?.(it) ?? {};
        if (style.mark) doc.rect(left, y - 1, 3, hgt).fill(style.mark);
        let x = left;
        cells.forEach((v, j) => {
          const c = cols[j];
          doc.fill(c.color?.(it) ?? INK).font(isTotal || c.bold ? 'bold' : 'body').text(v, x + 4 + (j === 0 ? 2 : 0), y + 3, { width: c.w * width - 8, align: c.align ?? 'left' });
          x += c.w * width;
        });
        y += hgt;
      });
    }
    const heading = (text) => {
      if (y + 60 > bottom()) { doc.addPage(); y = doc.page.margins.top; }
      doc.fill(INK).font('bold').fontSize(12).text(text, left, y);
      y += 20;
    };
    const neg = (v) => (v < 0 ? INK : null);

    // 1. Summary per fund
    heading('Summary');
    const sum = (k) => funds.reduce((a, f) => a + f[k], 0);
    table([
      { h: 'Fund', w: 0.32, v: (f) => f.name, bold: true },
      { h: 'Opening balance', w: 0.17, v: (f) => fmtRs(f.opening), align: 'right' },
      { h: 'Received', w: 0.17, v: (f) => fmtRs(f.received), align: 'right', color: () => LIME },
      { h: 'Spent', w: 0.17, v: (f) => fmtRs(f.spent), align: 'right' },
      { h: 'Closing balance', w: 0.17, v: (f) => (f.closing < 0 ? `${fmtRs(f.closing)} (overspent)` : fmtRs(f.closing)), align: 'right', color: (f) => neg(f.closing) },
    ], funds, { totalRow: funds.length > 1 ? { name: 'All funds', opening: sum('opening'), received: sum('received'), spent: sum('spent'), closing: sum('closing') } : null });
    y += 18;

    // 2. Spent by category
    if (categories.length) {
      heading('Spent by category');
      const total = categories.reduce((a, c) => a + c.amount, 0) || 1;
      const barW = width * 0.3;
      table([
        { h: 'Category', w: 0.3, v: (c) => c.label },
        { h: 'Spent', w: 0.18, v: (c) => fmtRs(c.amount), align: 'right' },
        { h: 'Share', w: 0.12, v: (c) => `${Math.round((c.amount / total) * 100)}%`, align: 'right' },
        { h: '', w: 0.4, v: () => '' },
      ], categories);
      // Bars drawn after the table rows, in the empty last column (one per row, same order).
      let by = y - categories.length * 22;
      for (const c of categories) {
        const w = Math.max(2, (c.amount / categories[0].amount) * barW);
        doc.roundedRect(left + width * 0.6 + 6, by + 4, w, 9, 2).fill(BLUE);
        by += 22;
      }
      y += 18;
    }

    // 3. Every entry
    heading('Entries');
    if (!rows.length) {
      doc.fill(MUTED).font('body').fontSize(9).text('No entries in this period.', left, y);
    } else {
      table([
        { h: 'Date', w: 0.09, v: (e) => e.date },
        { h: 'Fund', w: 0.13, v: (e) => e.fund_name },
        { h: 'Details', w: 0.30, v: (e) => [e.details, e.vendor ? `(${e.vendor})` : ''].filter(Boolean).join(' ') },
        { h: 'Category', w: 0.14, v: (e) => (e.kind === 'received' ? 'Cash received' : categoryLabel(e.category)) },
        { h: 'Qty', w: 0.06, v: (e) => e.quantity },
        { h: 'Spent', w: 0.09, v: (e) => (e.kind === 'expense' ? fmtRs(e.amount) : ''), align: 'right' },
        { h: 'Received', w: 0.09, v: (e) => (e.kind === 'received' ? fmtRs(e.amount) : ''), align: 'right', color: () => LIME },
        { h: 'Balance', w: 0.10, v: (e) => fmtRs(e.balance), align: 'right', color: (e) => (e.balance < 0 ? INK : MUTED), bold: false },
      ], rows, { rowStyle: (e) => (e.kind === 'received' ? { mark: LIME } : null) });
    }

    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i += 1) {
      doc.switchToPage(i);
      doc.page.margins.bottom = 0; // the footer sits below the margin; without this pdfkit starts a blank page
      doc.fill(MUTED).font('body').fontSize(8).text(`Page ${i + 1} of ${range.count}`, left, doc.page.height - 24, { width, align: 'right', lineBreak: false });
    }
    doc.end();
  });
}
