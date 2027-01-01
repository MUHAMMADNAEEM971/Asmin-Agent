// A printable report: Opsly header band, optional summary line, then one or more tables.
// Used by the Employees and Assets exports (Expenses keeps its own richer layout).
import { createRequire } from 'node:module';
import path from 'node:path';
import PDFDocument from 'pdfkit';

const require = createRequire(import.meta.url);
const FONT_DIR = path.join(path.dirname(require.resolve('dejavu-fonts-ttf/package.json')), 'ttf');
const BLUE = '#2432dd';
const INK = '#171a2c';
const MUTED = '#5b6077';

/**
 * @param {object} p
 * @param {string} p.title        e.g. "Asset inventory"
 * @param {string} [p.subtitle]   e.g. "Status: assigned · 42 assets"
 * @param {Array<{heading?:string, columns:Array<{h:string,w:number,align?:string}>, rows:Array<Array<string|number>>, empty?:string}>} p.sections
 *        column widths are fractions of the page width and should add up to 1.
 */
export function tablePdf({ title, subtitle = '', sections, madeAt = new Date() }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 36, bufferPages: true, info: { Title: `Opsly · ${title}`, Creator: 'Opsly' } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.registerFont('body', path.join(FONT_DIR, 'DejaVuSans.ttf'));
    doc.registerFont('bold', path.join(FONT_DIR, 'DejaVuSans-Bold.ttf'));
    const left = doc.page.margins.left;
    const width = doc.page.width - left - doc.page.margins.right;
    const bottom = () => doc.page.height - doc.page.margins.bottom - 14;

    doc.rect(0, 0, doc.page.width, 64).fill(BLUE);
    doc.fill('#ffffff').font('bold').fontSize(18).text('Opsly', left, 16, { lineBreak: false });
    const brandW = doc.widthOfString('Opsly');
    doc.font('body').fontSize(13).text(title, left + brandW + 14, 21, { lineBreak: false });
    doc.fontSize(9).text(`${subtitle ? `${subtitle} · ` : ''}made ${madeAt.toISOString().slice(0, 16).replace('T', ' ')} UTC`, left, 42);
    let y = 80;

    for (const sec of sections) {
      if (sec.heading) {
        if (y + 60 > bottom()) { doc.addPage(); y = doc.page.margins.top; }
        doc.fill(INK).font('bold').fontSize(12).text(sec.heading, left, y);
        y += 20;
      }
      const cols = sec.columns;
      const head = () => {
        doc.rect(left, y, width, 20).fill('#eef0ff');
        let x = left;
        doc.fill(BLUE).font('bold').fontSize(8.5);
        for (const c of cols) { doc.text(c.h, x + 4, y + 6, { width: c.w * width - 8, align: c.align ?? 'left', lineBreak: false }); x += c.w * width; }
        y += 22;
      };
      head();
      if (!sec.rows.length) {
        doc.fill(MUTED).font('body').fontSize(9).text(sec.empty ?? 'Nothing to show.', left + 6, y + 2);
        y += 22;
      }
      sec.rows.forEach((row, i) => {
        doc.font('body').fontSize(8.5);
        const cells = row.map((v) => String(v ?? ''));
        const hgt = Math.max(16, ...cells.map((v, j) => doc.heightOfString(v || ' ', { width: cols[j].w * width - 8 }))) + 6;
        if (y + hgt > bottom()) { doc.addPage(); y = doc.page.margins.top; head(); doc.font('body').fontSize(8.5); }
        if (i % 2) doc.rect(left, y - 1, width, hgt).fill('#f6f7fb');
        let x = left;
        cells.forEach((v, j) => {
          doc.fill(INK).text(v, x + 4, y + 3, { width: cols[j].w * width - 8, align: cols[j].align ?? 'left' });
          x += cols[j].w * width;
        });
        y += hgt;
      });
      y += 16;
    }
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i += 1) {
      doc.switchToPage(i);
      doc.fill(MUTED).font('body').fontSize(8).text(`Page ${i + 1} of ${range.count}`, left, doc.page.height - doc.page.margins.bottom + 4, { width, align: 'right', lineBreak: false });
    }
    doc.end();
  });
}
