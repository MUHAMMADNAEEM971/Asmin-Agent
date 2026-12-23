// Export tasks as CSV, Excel, PDF, Word, JSON, iCalendar, Markdown or plain text.
// Column names match the importer, so an exported CSV/Excel file can be imported back unchanged.
import { createRequire } from 'node:module';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, HeadingLevel, AlignmentType, ShadingType, PageOrientation } from 'docx';
import { writeXlsx } from './xlsx.js';
import { csvCell } from './tasks.js';

const require = createRequire(import.meta.url);
const FONT_DIR = path.join(path.dirname(require.resolve('dejavu-fonts-ttf/package.json')), 'ttf');

export const FORMATS = {
  csv: { mime: 'text/csv; charset=utf-8', ext: 'csv', label: 'CSV' },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: 'xlsx', label: 'Excel' },
  pdf: { mime: 'application/pdf', ext: 'pdf', label: 'PDF' },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ext: 'docx', label: 'Word' },
  json: { mime: 'application/json; charset=utf-8', ext: 'json', label: 'JSON' },
  ics: { mime: 'text/calendar; charset=utf-8', ext: 'ics', label: 'Calendar' },
  md: { mime: 'text/markdown; charset=utf-8', ext: 'md', label: 'Markdown' },
  txt: { mime: 'text/plain; charset=utf-8', ext: 'txt', label: 'Text' },
};

const STATUS = { todo: 'To do', in_progress: 'In progress', review: 'Review', done: 'Done' };
const PRIORITY = { low: 'Low', medium: 'Medium', high: 'High', urgent: 'Urgent' };
const REPEAT = { none: 'Does not repeat', daily: 'Daily', weekdays: 'Weekdays', weekly: 'Weekly', biweekly: 'Every 2 weeks', monthly: 'Monthly', quarterly: 'Quarterly', yearly: 'Yearly' };
const REMINDER = { none: '', at_due: 'At due time', '1h': '1 hour before', '1d': '1 day before', '2d': '2 days before', '1w': '1 week before' };

export function fmtMinutes(m) {
  if (!m) return '';
  const h = Math.floor(m / 60);
  const r = m % 60;
  return h && r ? `${h}h ${r}m` : h ? `${h}h` : `${r}m`;
}
const isoTime = (ms) => (ms ? new Date(ms).toISOString().replace('T', ' ').slice(0, 16) : '');

/** One flat row per task, shared by CSV, Excel and Word. */
export function flatten(tasks, { users, categoryLabel }) {
  const user = (id) => users[id];
  const columns = ['ID', 'Title', 'Status', 'Priority', 'Category', 'Department', 'Location', 'Start date', 'Due date', 'Due time',
    'Assignee', 'Assignee email', 'Labels', 'Checklist', 'Checklist progress', 'Repeat', 'Reminder', 'Estimate', 'Time spent',
    'Blocked by', 'Created', 'Updated', 'Completed', 'Description'];
  const rows = tasks.map((t) => [
    t.id, t.title, STATUS[t.status], PRIORITY[t.priority], categoryLabel(t.category), t.department, t.location,
    t.start_date ?? '', t.due_date ?? '', t.due_time ?? '', user(t.assignee_id)?.name ?? '', user(t.assignee_id)?.email ?? '',
    t.labels.join(', '), t.checklist.map((c) => `[${c.done ? 'x' : ' '}] ${c.text}`).join('; '),
    t.checklist.length ? `${t.checklist.filter((c) => c.done).length}/${t.checklist.length}` : '',
    t.recurrence === 'none' ? '' : REPEAT[t.recurrence], REMINDER[t.reminder] ?? '', fmtMinutes(t.estimate_minutes), fmtMinutes(t.spent_minutes),
    t.blocked_by ?? '', isoTime(t.created_at), isoTime(t.updated_at), isoTime(t.completed_at), t.description,
  ]);
  return { columns, rows };
}

export async function exportTasks(format, tasks, ctx) {
  const { columns, rows } = flatten(tasks, ctx);
  const title = ctx.title || 'Tasks';
  switch (format) {
    case 'csv':
      return Buffer.from(`\ufeff${[columns, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}`, 'utf8');
    case 'xlsx':
      return writeXlsx({ sheetName: 'Tasks', header: columns, rows, widths: [6, 40, 12, 10, 14, 14, 14, 12, 12, 9, 18, 24, 20, 40, 10, 14, 14, 9, 9, 9, 17, 17, 17, 60] });
    case 'json':
      return Buffer.from(JSON.stringify({
        app: 'Opsly', exported_at: new Date().toISOString(), count: tasks.length,
        tasks: tasks.map((t) => ({ ...t, can: undefined, assignee_name: ctx.users[t.assignee_id]?.name ?? null, assignee_email: ctx.users[t.assignee_id]?.email ?? null })),
      }, null, 2), 'utf8');
    case 'ics': return Buffer.from(toIcs(tasks, ctx), 'utf8');
    case 'md': return Buffer.from(toMarkdown(tasks, ctx, title), 'utf8');
    case 'txt': return Buffer.from(toText(tasks, ctx), 'utf8');
    case 'pdf': return toPdf(tasks, ctx, title);
    case 'docx': return toDocx(tasks, ctx, title);
    default: throw new Error('Unknown export format.');
  }
}

// ---------- iCalendar (Google Calendar, Outlook, Apple Calendar) ----------
const icsEsc = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/[,;]/g, (c) => `\\${c}`);
function fold(line) {
  // RFC 5545: lines over 75 octets are folded with CRLF + space.
  const out = [];
  let cur = '';
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch) > 74) { out.push(cur); cur = ` ${ch}`; } else cur += ch;
  }
  out.push(cur);
  return out.join('\r\n');
}
function toIcs(tasks, ctx) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Opsly//Tasks//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:Opsly tasks'];
  const RR = { daily: 'FREQ=DAILY', weekdays: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', weekly: 'FREQ=WEEKLY', biweekly: 'FREQ=WEEKLY;INTERVAL=2', monthly: 'FREQ=MONTHLY', quarterly: 'FREQ=MONTHLY;INTERVAL=3', yearly: 'FREQ=YEARLY' };
  const ALARM = { at_due: '-PT0M', '1h': '-PT1H', '1d': '-P1D', '2d': '-P2D', '1w': '-P1W' };
  for (const t of tasks.filter((x) => x.due_date)) {
    const d = t.due_date.replace(/-/g, '');
    lines.push('BEGIN:VEVENT', `UID:opsly-task-${t.id}@opsly`, `DTSTAMP:${stamp}`);
    if (t.due_time) {
      const start = `${d}T${t.due_time.replace(':', '')}00`;
      const mins = Math.max(15, Math.min(t.estimate_minutes || 30, 8 * 60));
      const end = new Date(Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8), +t.due_time.slice(0, 2), +t.due_time.slice(3, 5) + mins));
      lines.push(`DTSTART:${start}`, `DTEND:${end.toISOString().replace(/[-:]/g, '').slice(0, 15)}`);
    } else {
      const next = new Date(Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8) + 1)).toISOString().slice(0, 10).replace(/-/g, '');
      lines.push(`DTSTART;VALUE=DATE:${d}`, `DTEND;VALUE=DATE:${next}`);
    }
    lines.push(`SUMMARY:${icsEsc(`${t.status === 'done' ? '✓ ' : ''}${t.title}`)}`);
    const desc = [t.description, `Status: ${STATUS[t.status]} · Priority: ${PRIORITY[t.priority]}`, ctx.users[t.assignee_id] ? `Assignee: ${ctx.users[t.assignee_id].name}` : '',
      t.checklist.length ? `Checklist:\n${t.checklist.map((c) => `${c.done ? '[x]' : '[ ]'} ${c.text}`).join('\n')}` : ''].filter(Boolean).join('\n\n');
    lines.push(`DESCRIPTION:${icsEsc(desc)}`);
    if (t.location) lines.push(`LOCATION:${icsEsc(t.location)}`);
    lines.push(`CATEGORIES:${icsEsc(ctx.categoryLabel(t.category))}`);
    lines.push(`PRIORITY:${{ urgent: 1, high: 3, medium: 5, low: 9 }[t.priority]}`);
    if (t.recurrence !== 'none' && RR[t.recurrence]) lines.push(`RRULE:${RR[t.recurrence]}`);
    if (t.reminder !== 'none' && ALARM[t.reminder] && t.status !== 'done') {
      lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsEsc(t.title)}`, `TRIGGER:${ALARM[t.reminder]}`, 'END:VALARM');
    }
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

// ---------- Markdown / plain text ----------
function toMarkdown(tasks, ctx, title) {
  const out = [`# ${title}`, '', `Exported from Opsly on ${new Date().toISOString().slice(0, 10)} · ${tasks.length} task${tasks.length === 1 ? '' : 's'}`, ''];
  for (const [status, label] of Object.entries(STATUS)) {
    const list = tasks.filter((t) => t.status === status);
    if (!list.length) continue;
    out.push(`## ${label} (${list.length})`, '');
    for (const t of list) {
      const meta = [t.due_date && `due ${t.due_date}${t.due_time ? ` ${t.due_time}` : ''}`, PRIORITY[t.priority], ctx.categoryLabel(t.category),
        ctx.users[t.assignee_id] && `@${ctx.users[t.assignee_id].name}`, ...t.labels.map((l) => `#${l}`)].filter(Boolean).join(' · ');
      out.push(`- [${t.status === 'done' ? 'x' : ' '}] **${t.title.replace(/([*_`[\]])/g, '\\$1')}** — ${meta}`);
      if (t.description) out.push(...t.description.split('\n').map((l) => `  > ${l}`));
      for (const c of t.checklist) out.push(`  - [${c.done ? 'x' : ' '}] ${c.text}`);
    }
    out.push('');
  }
  return out.join('\n');
}

// Quick-add syntax, one task per line, so the file can be imported back into Opsly.
function toText(tasks, ctx) {
  const REP = { daily: 'every day', weekdays: 'every weekday', weekly: 'every week', biweekly: 'every 2 weeks', monthly: 'every month', quarterly: 'quarterly', yearly: 'yearly' };
  return `${tasks.map((t) => {
    const u = ctx.users[t.assignee_id];
    return [`[${t.status === 'done' ? 'x' : ' '}]`, t.title, t.due_date, t.due_time && `at ${t.due_time}`, t.priority !== 'medium' && `!${t.priority}`,
      t.category !== 'general' && `#${t.category}`, ...t.labels.map((l) => `#${l}`), u && `@${u.email.split('@')[0]}`, REP[t.recurrence]].filter(Boolean).join(' ');
  }).join('\n')}\n`;
}

// ---------- PDF ----------
function toPdf(tasks, ctx, title) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 36, bufferPages: true, info: { Title: title, Creator: 'Opsly' } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    // The task data rides along as an attachment, so this PDF can be imported back into Opsly exactly.
    doc.file(Buffer.from(JSON.stringify({ app: 'Opsly', tasks: tasks.map((t) => ({ ...t, can: undefined, assignee_email: ctx.users[t.assignee_id]?.email ?? null })) })), {
      name: 'opsly-tasks.json', type: 'application/json', description: 'Opsly task data (used when importing this PDF)',
    });
    doc.registerFont('body', path.join(FONT_DIR, 'DejaVuSans.ttf'));
    doc.registerFont('bold', path.join(FONT_DIR, 'DejaVuSans-Bold.ttf'));
    const BLUE = '#2432dd';
    const LIME = '#5f9e14'; // the deeper lime: the bright one is too faint on white paper
    const left = doc.page.margins.left;
    const width = doc.page.width - left - doc.page.margins.right;
    const cols = [
      { h: 'Title', w: 0.30, v: (t) => t.title },
      { h: 'Status', w: 0.09, v: (t) => STATUS[t.status] },
      { h: 'Priority', w: 0.08, v: (t) => PRIORITY[t.priority] },
      { h: 'Due', w: 0.11, v: (t) => [t.due_date, t.due_time].filter(Boolean).join(' ') },
      { h: 'Assignee', w: 0.13, v: (t) => ctx.users[t.assignee_id]?.name ?? '' },
      { h: 'Category', w: 0.10, v: (t) => [ctx.categoryLabel(t.category), t.department].filter(Boolean).join(' · ') },
      { h: 'Checklist', w: 0.08, v: (t) => (t.checklist.length ? `${t.checklist.filter((c) => c.done).length}/${t.checklist.length}` : '') },
      { h: 'Labels', w: 0.11, v: (t) => t.labels.map((l) => `#${l}`).join(' ') },
    ];
    // Header band
    doc.rect(0, 0, doc.page.width, 64).fill(BLUE);
    doc.fill('#ffffff').font('bold').fontSize(18).text('Opsly', left, 18, { continued: true }).font('body').fontSize(12).text(`   ${title}`, { baseline: 'alphabetic' });
    doc.fontSize(9).text(`Exported ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC · ${tasks.length} task${tasks.length === 1 ? '' : 's'}${ctx.filterSummary ? ` · ${ctx.filterSummary}` : ''}`, left, 42);
    let y = 80;
    const drawHeader = () => {
      doc.rect(left, y, width, 20).fill('#eef0ff');
      let x = left;
      doc.fill(BLUE).font('bold').fontSize(8.5);
      for (const c of cols) { doc.text(c.h, x + 4, y + 6, { width: c.w * width - 8, lineBreak: false }); x += c.w * width; }
      y += 22;
    };
    drawHeader();
    doc.font('body').fontSize(8.5);
    tasks.forEach((t, i) => {
      const cells = cols.map((c) => String(c.v(t) ?? ''));
      const hgt = Math.max(16, ...cells.map((v, j) => doc.heightOfString(v || ' ', { width: cols[j].w * width - 8 }))) + 6;
      if (y + hgt > doc.page.height - doc.page.margins.bottom - 14) { doc.addPage(); y = doc.page.margins.top; drawHeader(); doc.font('body').fontSize(8.5); }
      if (i % 2) doc.rect(left, y - 1, width, hgt).fill('#f6f7fb');
      if (t.priority === 'urgent' || t.priority === 'high') doc.rect(left, y - 1, 3, hgt).fill(LIME);
      let x = left;
      cells.forEach((v, j) => {
        doc.fill(t.status === 'done' ? '#5b6077' : '#171a2c').font(j === 0 ? 'bold' : 'body').text(v, x + 4 + (j === 0 ? 2 : 0), y + 3, { width: cols[j].w * width - 8 });
        x += cols[j].w * width;
      });
      y += hgt;
    });
    if (!tasks.length) doc.fill('#5b6077').text('No tasks match this export.', left, y + 10);
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i += 1) {
      doc.switchToPage(i);
      doc.page.margins.bottom = 0; // the footer sits below the margin; without this pdfkit starts a blank page
      doc.fill('#5b6077').font('body').fontSize(8).text(`Page ${i + 1} of ${range.count}`, left, doc.page.height - 24, { width, align: 'right', lineBreak: false });
    }
    doc.end();
  });
}

// ---------- Word ----------
async function toDocx(tasks, ctx, title) {
  const cell = (text, { bold = false, head = false, w } = {}) => new TableCell({
    width: w ? { size: w, type: WidthType.PERCENTAGE } : undefined,
    shading: head ? { type: ShadingType.CLEAR, color: 'auto', fill: '2432DD' } : undefined,
    children: [new Paragraph({ children: [new TextRun({ text: String(text ?? ''), bold: bold || head, color: head ? 'FFFFFF' : undefined, size: 18 })] })],
  });
  const head = ['Title', 'Status', 'Priority', 'Due', 'Assignee', 'Category', 'Checklist progress'];
  const widths = [34, 11, 10, 12, 14, 11, 8];
  const table = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [
      new TableRow({ tableHeader: true, children: head.map((x, i) => cell(x, { head: true, w: widths[i] })) }),
      ...tasks.map((t) => new TableRow({
        children: [t.title, STATUS[t.status], PRIORITY[t.priority], [t.due_date, t.due_time].filter(Boolean).join(' '),
          ctx.users[t.assignee_id]?.name ?? '', ctx.categoryLabel(t.category),
          t.checklist.length ? `${t.checklist.filter((c) => c.done).length}/${t.checklist.length}` : ''].map((x, i) => cell(x, { bold: i === 0, w: widths[i] })),
      })),
    ],
  });
  const details = tasks.filter((t) => t.description || t.checklist.length).flatMap((t) => [
    new Paragraph({ heading: HeadingLevel.HEADING_3, children: [new TextRun(t.title)] }),
    ...(t.description ? t.description.split('\n').map((l) => new Paragraph({ children: [new TextRun(l)] })) : []),
    ...t.checklist.map((c) => new Paragraph({ bullet: { level: 0 }, children: [new TextRun(`${c.done ? '☑' : '☐'} ${c.text}`)] })),
  ]);
  const doc = new Document({
    creator: 'Opsly', title,
    sections: [{
      properties: { page: { size: { orientation: PageOrientation.LANDSCAPE } } },
      children: [
        new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun({ text: 'Opsly', color: '2432DD', bold: true }), new TextRun(` · ${title}`)] }),
        new Paragraph({ alignment: AlignmentType.LEFT, children: [new TextRun({ text: `Exported ${new Date().toISOString().slice(0, 10)} · ${tasks.length} task${tasks.length === 1 ? '' : 's'}${ctx.filterSummary ? ` · ${ctx.filterSummary}` : ''}`, color: '5B6077' })] }),
        new Paragraph(''),
        table,
        ...(details.length ? [new Paragraph(''), new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun('Details')] }), ...details] : []),
      ],
    }],
  });
  return Packer.toBuffer(doc);
}
