// Import tasks from CSV, TSV, Excel (.xlsx, .xls), OpenDocument (.ods, .odt), JSON, XML, plain text in any
// encoding, Markdown, PDF, Word (.docx, .doc), RTF, HTML, PowerPoint (.pptx), email (.eml) and iCalendar (.ics).
// Step 1 parseFile(): turn any file into either a table (columns + rows) or a list of records.
// Step 2 normalizeRow(): map one row to a clean task, with errors and warnings for the preview.
// Nothing is written here; app.js validates again and inserts everything in one transaction.
import { readXlsx, excelSerialToDate, loadZip } from './xlsx.js';
import { decodeText, looksLikeText, tabTable, isOle, readXls, readDoc, readOds, readOdt, readPptx, readRtf, readHtml, readXml, readEml } from './importFormats.js';
import { parseQuickAdd } from '../public/js/quickadd.js';
import { STATUSES, PRIORITIES, CATEGORIES, RECURRENCES, REMINDERS, isValidDate, isValidTime } from './tasks.js';

export const MAX_ROWS = 2000;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

export const FIELDS = {
  title: 'Title', description: 'Description', status: 'Status', priority: 'Priority', category: 'Category',
  start_date: 'Start date', due_date: 'Due date', due_time: 'Due time', assignee: 'Assignee (name or email)',
  labels: 'Labels', checklist: 'Checklist', recurrence: 'Repeat', reminder: 'Reminder',
  estimate: 'Estimate', spent: 'Time spent', department: 'Department', location: 'Location',
};

// Header words people use in real spreadsheets, per field.
const SYNONYMS = {
  title: ['title', 'task', 'task name', 'name', 'subject', 'summary', 'item', 'todo', 'to do', 'action', 'activity', 'issue'],
  description: ['description', 'details', 'detail', 'notes', 'note', 'body', 'comments', 'info', 'remarks'],
  status: ['status', 'state', 'stage', 'progress', 'done', 'completed', 'complete'],
  priority: ['priority', 'importance', 'urgency', 'severity', 'prio'],
  category: ['category', 'type', 'area', 'group', 'kind', 'project'],
  start_date: ['start', 'start date', 'starts', 'begin', 'from', 'start on'],
  due_date: ['due', 'due date', 'deadline', 'date', 'due on', 'end', 'end date', 'finish', 'target date', 'by'],
  due_time: ['due time', 'time', 'at'],
  assignee: ['assignee', 'assigned', 'assigned to', 'owner', 'responsible', 'person', 'user', 'who', 'assignee email', 'email'],
  labels: ['labels', 'label', 'tags', 'tag', 'keywords'],
  checklist: ['checklist', 'subtasks', 'sub tasks', 'steps', 'items', 'check list'],
  recurrence: ['repeat', 'repeats', 'recurrence', 'recurring', 'frequency', 'interval'],
  reminder: ['reminder', 'remind', 'alert', 'notify'],
  estimate: ['estimate', 'estimated', 'estimate hours', 'effort', 'hours', 'duration', 'estimated time', 'estimate (h)'],
  spent: ['time spent', 'spent', 'actual', 'logged', 'actual hours', 'time logged'],
  department: ['department', 'dept', 'team', 'division', 'unit'],
  location: ['location', 'site', 'office', 'place', 'branch', 'room'],
};
const norm = (s) => String(s ?? '').toLowerCase().replace(/[_\-./]+/g, ' ').replace(/[^\p{L}\p{N} ()]/gu, '').replace(/\s+/g, ' ').trim();

export function guessMapping(columns) {
  const mapping = {};
  const used = new Set();
  // Pass 1: exact synonym; pass 2: header contains a synonym word.
  for (const pass of [1, 2]) {
    columns.forEach((col, i) => {
      if (mapping[i]) return;
      if (/%|percent/i.test(String(col ?? ''))) return; // "Progress %" is a number, not a status
      const n = norm(col);
      for (const [field, words] of Object.entries(SYNONYMS)) {
        if (used.has(field)) continue;
        if (pass === 2 && /progress|percent|%/.test(n) && field !== 'status') continue;
        if (pass === 2 && field === 'status' && /checklist/.test(n)) continue;
        const hit = pass === 1 ? words.includes(n) : words.some((w) => w.length > 3 && n.includes(w));
        if (hit) { mapping[i] = field; used.add(field); return; }
      }
    });
  }
  // Exports from Opsly carry "Assignee email" next to "Assignee": prefer the email for matching.
  const emailCol = columns.findIndex((c) => norm(c) === 'assignee email');
  if (emailCol >= 0) {
    for (const [i, f] of Object.entries(mapping)) if (f === 'assignee') delete mapping[i];
    mapping[emailCol] = 'assignee';
  }
  return mapping;
}

// ---------------- file parsing ----------------

export function parseCsv(text, { maxRows = MAX_ROWS + 1 } = {}) {
  const t = text.replace(/^\uFEFF/, '');
  const firstLine = t.split(/\r?\n/, 1)[0] ?? '';
  const [delim] = ['\t', ';', ','].map((d) => [d, firstLine.split(d).length]).sort((a, b) => b[1] - a[1])
    .find(([, n]) => n > 1) ?? [','];
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < t.length; i += 1) {
    const c = t[i];
    if (q) {
      if (c === '"' && t[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"' && cell === '') q = true;
    else if (c === delim) { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && t[i + 1] === '\n') i += 1;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
      if (rows.length > maxRows) break;
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  // Opsly's CSV export prefixes formula-like cells with ' to keep spreadsheets safe; undo that on import.
  return rows.map((r) => r.map((x) => (/^'[=+\-@]/.test(x) ? x.slice(1) : x)));
}

const tableFrom = (rows) => {
  const width = Math.min(100, Math.max(...rows.map((r) => r.length)));
  const header = Array.from({ length: width }, (_, i) => String(rows[0][i] ?? '').trim() || `Column ${i + 1}`);
  return { kind: 'table', columns: header, rows: rows.slice(1).map((r) => Array.from({ length: width }, (_, i) => r[i] ?? '')) };
};

// Text lines -> records. Supports:
//  - "Key: value" blocks separated by blank lines (Title:, Due:, Priority:, ...)
//  - otherwise one task per line, with quick-add syntax ("Pay rent friday !high #finance @sara")
const BULLET = /^\s*(?:[-*•▪◦‣]+|\d{1,3}[.)]|[a-z][.)])\s+/i;
const BOX = /^\s*\[( |x|X|✓|✔)\]\s*/;
export function linesToRecords(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).map((l) => l.replace(/\s+$/, ''));
  const keyRe = /^\s*([\p{L} ()]{2,30}?)\s*[:=]\s*(.*)$/u;
  const blocks = [];
  let cur = [];
  for (const l of lines) { if (!l.trim()) { if (cur.length) blocks.push(cur); cur = []; } else cur.push(l); }
  if (cur.length) blocks.push(cur);
  const fieldOf = (k) => { const n = norm(k); return Object.entries(SYNONYMS).find(([, w]) => w.includes(n))?.[0]; };
  const keyed = blocks.filter((b) => b.filter((l) => { const m = keyRe.exec(l); return m && fieldOf(m[1]); }).length >= 2);
  if (keyed.length && keyed.length >= blocks.length / 2) {
    const records = [];
    for (const b of blocks) {
      // A block of plain lines between keyed blocks is still a list of tasks: never drop it.
      if (!keyed.includes(b)) { records.push(...plainLines(b)); continue; }
      const rec = {};
      let last = null;
      for (const l of b) {
        const m = keyRe.exec(l);
        const f = m && fieldOf(m[1]);
        if (f) { rec[f] = m[2].trim(); last = f; } else if (last) rec[last] = `${rec[last]}\n${l.trim()}`; else rec.title = l.trim();
      }
      if (Object.keys(rec).length) records.push(rec);
    }
    return { kind: 'records', format: 'blocks', records };
  }
  return { kind: 'records', format: 'lines', records: plainLines(lines) };
}

/** One task per line (bullets, checkboxes, Markdown export lines); indented lines add detail to the task above. */
function plainLines(lines) {
  const records = [];
  for (const raw of lines) {
    let l = raw.trim();
    if (!l || /^#{1,6}\s/.test(l) || /^[-=_*]{3,}$/.test(l) || /^page \d+( of \d+)?$/i.test(l) || /^exported (from|on)\b/i.test(l)) continue;
    const indented = /^(\s{2,}|\t)/.test(raw) && records.length;
    // Indented lines under a task: "> text" adds to its description, a bullet adds a checklist item.
    if (indented && /^>\s?/.test(l)) { const r = records[records.length - 1]; r.description = [r.description, l.replace(/^>\s?/, '')].filter((x) => x !== undefined).join('\n'); continue; }
    if (indented && (BULLET.test(l) || BOX.test(l))) {
      const item = l.replace(BULLET, '');
      const b = BOX.exec(item);
      const r = records[records.length - 1];
      r.checklist = [r.checklist, `${b && b[1].trim() ? '[x] ' : ''}${item.replace(BOX, '')}`].filter(Boolean).join('; ');
      continue;
    }
    l = l.replace(BULLET, '');
    let done = false;
    const box = BOX.exec(l);
    if (box) { done = box[1].trim() !== ''; l = l.replace(BOX, ''); }
    if (!l) continue;
    // Markdown export style: **Title** — due 2026-01-05 14:30 · High · IT · @Name · #label
    const md = /^\*\*(.+?)\*\*\s*(?:—|--|-)\s*(.*)$/.exec(l);
    if (md) {
      const rec = { title: md[1].replace(/\\([*_`[\]])/g, '$1'), ...(done ? { status: 'done' } : {}) };
      for (const part of md[2].split(/\s+·\s+/)) {
        const p = part.trim();
        const due = /^due\s+(\d{4}-\d{2}-\d{2})(?:\s+(\d{2}:\d{2}))?$/.exec(p);
        if (due) { rec.due_date = due[1]; if (due[2]) rec.due_time = due[2]; } else if (/^@/.test(p)) rec.assignee = p.slice(1);
        else if (/^#/.test(p)) rec.labels = [rec.labels, p.slice(1)].filter(Boolean).join(', ');
        else if (/^(low|medium|high|urgent)$/i.test(p)) rec.priority = p;
        else if (p) rec.category = p;
      }
      records.push(rec);
      continue;
    }
    records.push({ line: l.replace(/^\*\*(.+)\*\*$/, '$1'), ...(done ? { status: 'done' } : {}) });
  }
  return records;
}

function parseIcs(text) {
  const unfolded = text.replace(/\r?\n[ \t]/g, '');
  const records = [];
  for (const m of unfolded.matchAll(/BEGIN:(VEVENT|VTODO)([\s\S]*?)END:\1/g)) {
    const rec = {};
    for (const line of m[2].split(/\r?\n/)) {
      const mm = /^([A-Z-]+)(?:;[^:]*)?:(.*)$/.exec(line);
      if (!mm) continue;
      const val = mm[2].replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
      const k = mm[1];
      const asDate = (v) => {
        const d = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2}))?/.exec(v);
        return d ? { date: `${d[1]}-${d[2]}-${d[3]}`, time: d[4] ? `${d[4]}:${d[5]}` : null } : null;
      };
      if (k === 'SUMMARY') rec.title = val;
      else if (k === 'DESCRIPTION') rec.description = val;
      else if (k === 'DUE' || (k === 'DTSTART' && !rec.due_date)) {
        const d = asDate(val);
        if (d) { rec.due_date = d.date; if (d.time) rec.due_time = d.time; }
      } else if (k === 'STATUS') rec.status = val;
      else if (k === 'PRIORITY') { const n = Number(val); if (n > 0) rec.priority = n <= 2 ? 'urgent' : n <= 4 ? 'high' : n === 5 ? 'medium' : 'low'; }
      else if (k === 'CATEGORIES') rec.labels = val;
      else if (k === 'RRULE') rec.recurrence = (/FREQ=(\w+)/.exec(val)?.[1] ?? '').toLowerCase() + (/INTERVAL=2/.test(val) ? '2' : '');
    }
    if (m[1] === 'VEVENT' && rec.due_date && /DTEND/.test(m[2]) === false) { /* single-day event */ }
    if (rec.title) records.push(rec);
  }
  return { kind: 'records', format: 'ics', records };
}

async function parseDocx(buffer) {
  const zip = await loadZip(buffer);
  const doc = zip.file('word/document.xml');
  if (!doc) throw new Error('This Word file has no document body.');
  const xml = await doc.async('string');
  const text = (frag) => (frag.match(/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>|<w:tab\/>|<w:br\/>/g) || [])
    .map((t) => (t.startsWith('<w:tab') ? ' ' : t.startsWith('<w:br') ? '\n' : t.replace(/<[^>]+>/g, '')))
    .join('').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  // A table with a header row becomes a table import (largest table wins).
  const tables = [...xml.matchAll(/<w:tbl>([\s\S]*?)<\/w:tbl>/g)].map((m) => [...m[1].matchAll(/<w:tr\b[\s\S]*?<\/w:tr>/g)]
    .map((r) => [...r[0].matchAll(/<w:tc>([\s\S]*?)<\/w:tc>/g)].map((c) => text(c[1]).trim())));
  const best = tables.sort((a, b) => b.length - a.length)[0];
  if (best && best.length >= 2 && Object.keys(guessMapping(best[0])).length) return tableFrom(best);
  const paragraphs = [...xml.matchAll(/<w:p\b[\s\S]*?<\/w:p>/g)].map((p) => {
    const isList = /<w:numPr>/.test(p[0]);
    const isHeading = /<w:pStyle w:val="(Title|Heading\d|Subtitle)"/i.test(p[0]);
    const t = text(p[0]);
    return t && isHeading ? `# ${t}` : isList && t ? `- ${t}` : t;
  });
  return linesToRecords(paragraphs.join('\n'));
}

async function parsePdf(buffer) {
  const { extractText, getDocumentProxy } = await import('unpdf');
  let pdf;
  try { pdf = await getDocumentProxy(new Uint8Array(buffer)); } catch { throw new Error('This PDF could not be read. It may be damaged or password-protected.'); }
  // PDFs exported from Opsly carry their task data as an attachment: use it for an exact import.
  try {
    const att = await pdf.getAttachments();
    const list = att instanceof Map ? [...att.entries()] : Object.entries(att ?? {});
    const [id, entry] = list.find(([, a]) => a?.filename === 'opsly-tasks.json') ?? [];
    const content = entry ? (entry.content ?? await pdf.getAttachmentContent?.(id)) : null;
    if (content && content.length < MAX_FILE_BYTES) {
      const data = JSON.parse(Buffer.from(content).toString('utf8'));
      if (Array.isArray(data?.tasks) && data.tasks.length) return jsonToTable(data.tasks);
    }
  } catch { /* fall back to reading the text */ }
  if (pdf.numPages > 200) throw new Error('PDFs with more than 200 pages are not supported.');
  const { text } = await extractText(pdf, { mergePages: false });
  const all = (Array.isArray(text) ? text : [text]).join('\n');
  if (!all.trim()) throw new Error('No text found in this PDF. Scanned images cannot be imported; export the list as text, CSV or Excel instead.');
  return linesToRecords(all);
}

function jsonToTable(list) {
  const objects = list.filter((x) => x && typeof x === 'object' && !Array.isArray(x)).slice(0, MAX_ROWS + 1);
  const skip = new Set(['id', 'can', 'version', 'created_by', 'created_at', 'updated_at', 'completed_at', 'deleted_at', 'deleted_by', 'spawned_next_id', 'assignee_id', 'blocked_by']);
  const columns = [...new Set(objects.flatMap((o) => Object.keys(o)))].filter((c) => !skip.has(c)).slice(0, 100);
  const cellOf = (v) => {
    if (v === null || v === undefined) return '';
    if (Array.isArray(v)) return v.map((x) => (x && typeof x === 'object' ? `${x.done ? '[x] ' : '[ ] '}${x.text ?? ''}` : String(x))).join('; ');
    if (typeof v === 'object') return JSON.stringify(v);
    return v;
  };
  return { kind: 'table', columns, rows: objects.map((o) => columns.map((c) => cellOf(o[c]))) };
}

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif', 'bmp', 'tif', 'tiff', 'svg']);
const ARCHIVE_EXT = new Set(['zip', 'rar', '7z', 'gz', 'tar']);
// Programs, media and fonts never hold a task list: refuse them even if their bytes look like text.
const NEVER_EXT = new Set(['exe', 'dll', 'msi', 'com', 'scr', 'bat', 'cmd', 'ps1', 'vbs', 'apk', 'dmg', 'iso', 'bin', 'so', 'jar', 'class', 'app', 'mp3', 'mp4', 'wav', 'avi', 'mov', 'mkv', 'm4a', 'ttf', 'otf', 'woff', 'woff2', 'db', 'sqlite']);
/** Old Office files: a damaged or odd file gives a clear message, not an internal error. */
const oldOffice = (fn, kind) => {
  try { return fn(); } catch (err) {
    if (/^This /.test(err.message)) throw err;
    throw new Error(`This ${kind} file could not be read. It may be damaged. Open it and save it as ${kind === '.xls' ? '.xlsx or CSV' : '.docx or PDF'}, then import it.`);
  }
};
const APPLE_EXT = { numbers: 'Numbers: File → Export To → Excel or CSV', pages: 'Pages: File → Export To → Word or PDF', key: 'Keynote: File → Export To → PDF' };
// Is this a table of tasks? Its first row must look like a header: short cells, no quick-add marks
// (!high #tag @name [ ]), and at least one column named exactly like a task field (Task, Due, Owner...).
const mapsToTask = (rows) => {
  if (!rows || rows.length < 2) return false;
  const head = rows[0].map((c) => String(c ?? '').trim());
  if (head.some((c) => c.length > 40 || /(^|\s)[!#@]\w|\[\s?[xX✓]?\]/.test(c))) return false;
  const exact = new Set(Object.values(SYNONYMS).flat());
  const hits = head.filter((c) => exact.has(norm(c))).length;
  return hits >= Math.ceil(head.length / 2) && (head.length > 2 || hits === head.length);
};
const table = (rows, what) => {
  if (!rows || rows.length < 2) throw new Error(`The ${what} needs a header row and at least one task row.`);
  return tableFrom(rows);
};
/** Text: a tab-separated table (Excel "Text" / "Unicode text" export), a comma/semicolon table with task headers, or lines. */
function fromText(raw) {
  // Word and RTF lists arrive as "•<tab>text": make them ordinary list lines.
  const text = raw.replace(/^[ \t]*[•·▪◦‣\uF0B7\uF0A7o§-][ \t]*\t+/gm, '- ');
  const tabs = tabTable(text);
  if (mapsToTask(tabs)) return tableFrom(tabs);
  const first = text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] ?? '';
  if (/[,;]/.test(first)) { const rows = parseCsv(text); if (rows.length >= 2 && rows[0].length >= 2 && mapsToTask(rows)) return tableFrom(rows); }
  return linesToRecords(text);
}
/** A document with tables and text: the biggest task table wins, otherwise the text lines. */
const tablesOrText = (tables, text) => {
  const best = [...tables].sort((x, y) => y.length - x.length).find(mapsToTask);
  return best ? tableFrom(best) : linesToRecords(text);
};

export async function parseFile(filename, buffer) {
  const ext = (/\.([a-z0-9]+)$/i.exec(filename || '')?.[1] ?? '').toLowerCase();
  if (buffer.length > MAX_FILE_BYTES) throw new Error('The file is larger than 10 MB.');
  if (!buffer.length) throw new Error('The file is empty.');
  const asText = () => decodeText(buffer);
  const zipped = buffer[0] === 0x50 && buffer[1] === 0x4b;
  let out;
  switch (ext) {
    case 'csv': case 'tsv': {
      const rows = parseCsv(asText());
      if (rows.length < 2) throw new Error('The CSV needs a header row and at least one task row.');
      out = tableFrom(rows);
      break;
    }
    case 'xlsx': case 'xlsm': case 'xltx': case 'xltm':
      out = table(await readXlsx(buffer), 'spreadsheet');
      break;
    case 'xls': case 'xlt':
      // Many ".xls" files are really HTML, XML or text tables saved by other programs.
      if (isOle(buffer)) out = table(oldOffice(() => readXls(buffer), '.xls'), 'spreadsheet');
      else if (zipped) out = table(await readXlsx(buffer), 'spreadsheet');
      else if (/^\s*</.test(asText())) { const t = asText(); out = /<\?xml|urn:schemas-microsoft-com:office:spreadsheet/.test(t) && !/<table\b/i.test(t) ? table(readXml(t), 'spreadsheet') : tablesOrText(readHtml(t).tables, readHtml(t).text); }
      else {
        const t = looksLikeText(buffer) ? fromText(asText()) : null;
        if (t?.kind !== 'table') throw new Error('This .xls file could not be read. Open it in Excel and save it as .xlsx or CSV, then import it.');
        out = t;
      }
      break;
    case 'ods': case 'ots': case 'fods':
      out = table(ext === 'fods' ? readXml(asText()) : await readOds(buffer), 'spreadsheet');
      break;
    case 'json': {
      let data;
      try { data = JSON.parse(asText().replace(/^\uFEFF/, '')); } catch { throw new Error('This JSON file is not valid.'); }
      const list = Array.isArray(data) ? data : Array.isArray(data?.tasks) ? data.tasks
        : data && typeof data === 'object' ? Object.values(data).find((v) => Array.isArray(v) && v.some((x) => x && typeof x === 'object')) : null;
      if (!list || !list.length) throw new Error('JSON must be a list of tasks, or an object with a "tasks" list.');
      out = jsonToTable(list.map((x) => (typeof x === 'string' ? { title: x } : x)));
      break;
    }
    case 'xml': {
      const rows = readXml(asText());
      if (!rows.length) throw new Error('No list of records was found in this XML file.');
      out = tableFrom(rows);
      break;
    }
    case 'md': case 'markdown': out = linesToRecords(asText()); break;
    case 'ics': case 'ical': case 'ifb': case 'vcs': out = parseIcs(asText()); break;
    case 'docx': case 'docm': case 'dotx': out = await parseDocx(buffer); break;
    case 'doc': case 'dot':
      if (isOle(buffer)) out = fromText(oldOffice(() => readDoc(buffer), '.doc'));
      else if (/^\s*\{\\rtf/.test(buffer.subarray(0, 20).toString('latin1'))) out = fromText(readRtf(buffer.toString('latin1')));
      else if (zipped) out = await parseDocx(buffer);
      else if (looksLikeText(buffer)) { const t = asText(); out = /^\s*</.test(t) ? tablesOrText(readHtml(t).tables, readHtml(t).text) : fromText(t); }
      else throw new Error('This .doc file could not be read. Open it in Word and save it as .docx or PDF, then import it.');
      break;
    case 'rtf': out = fromText(readRtf(buffer.toString('latin1'))); break;
    case 'odt': case 'ott': { const d = await readOdt(buffer); out = tablesOrText(d.tables, d.text); break; }
    case 'pptx': case 'pptm': case 'ppsx': out = linesToRecords(await readPptx(buffer)); break;
    case 'html': case 'htm': case 'xhtml': case 'mht': case 'mhtml': { const d = readHtml(asText()); out = tablesOrText(d.tables, d.text); break; }
    case 'eml': case 'msg': {
      if (ext === 'msg' && isOle(buffer)) throw new Error('Outlook .msg files cannot be read. In Outlook, save the email as .eml or copy its text into a .txt file, then import it.');
      const { subject, body } = readEml(asText());
      const fromBody = body ? linesToRecords(body) : { kind: 'records', format: 'lines', records: [] };
      out = fromBody.records.length ? fromBody : { kind: 'records', format: 'lines', records: subject ? [{ line: subject }] : [] };
      break;
    }
    case 'pdf': out = await parsePdf(buffer); break;
    case 'ppt': throw new Error('Old PowerPoint files (.ppt) cannot be read. Save the file as .pptx or PDF, then import it.');
    default: {
      if (IMAGE_EXT.has(ext)) throw new Error('Photos and scanned images cannot be read as text. Type the list into a text file, or export it from its app as Excel, CSV, Word or PDF.');
      if (NEVER_EXT.has(ext)) throw new Error('This file type cannot hold a task list. Use Excel, CSV, Word, PDF, OpenDocument, PowerPoint, RTF, HTML, XML, JSON, email, calendar or any text file.');
      if (ARCHIVE_EXT.has(ext)) throw new Error('Archives cannot be imported. Unzip it first and import the file inside.');
      if (APPLE_EXT[ext]) throw new Error(`Apple ${APPLE_EXT[ext]}, then import that file.`);
      // Any other file that is plain text (TXT, LOG, YAML, notes...) is read line by line.
      if (looksLikeText(buffer)) { out = fromText(asText()); break; }
      throw new Error('This file type cannot be read. Use Excel, CSV, Word, PDF, OpenDocument, PowerPoint, RTF, HTML, XML, JSON, email, calendar or any text file.');
    }
  }
  const count = out.kind === 'table' ? out.rows.length : out.records.length;
  if (!count) throw new Error('No tasks were found in this file.');
  if (count > MAX_ROWS) throw new Error(`This file has ${count} rows. Import at most ${MAX_ROWS} at a time.`);
  return { ...out, ext };
}

// ---------------- value normalisation ----------------

const STATUS_WORDS = {
  todo: ['todo', 'to do', 'open', 'new', 'not started', 'pending', 'backlog', 'planned', 'no', 'false', '0', 'needs action', 'needsaction'],
  in_progress: ['in progress', 'inprogress', 'doing', 'started', 'wip', 'active', 'working', 'ongoing', 'in process', 'in-process'],
  review: ['review', 'in review', 'waiting', 'qa', 'testing', 'approval', 'pending approval', 'on hold', 'blocked'],
  done: ['done', 'complete', 'completed', 'closed', 'finished', 'resolved', 'yes', 'true', '1', 'x', '✓', '✔', 'cancelled', 'canceled'],
};
const PRIORITY_WORDS = {
  low: ['low', 'minor', 'p4', '4', 'lowest', 'trivial', 'l', '9', '8', '7'],
  medium: ['medium', 'normal', 'p3', '3', 'moderate', 'med', 'm', 'average', '5', '6', '0'],
  high: ['high', 'important', 'major', 'p2', '2', 'h'],
  urgent: ['urgent', 'critical', 'asap', 'blocker', 'p1', '1', 'highest', 'p0', 'emergency', 'u'],
};
const REPEAT_WORDS = {
  none: ['', 'none', 'no', 'never', 'once', 'one time', 'does not repeat', 'false', '0'],
  daily: ['daily', 'every day', 'day', 'everyday'],
  weekdays: ['weekdays', 'every weekday', 'workdays', 'business days', 'mon fri', 'monday to friday'],
  weekly: ['weekly', 'every week', 'week'],
  biweekly: ['biweekly', 'fortnightly', 'every 2 weeks', 'every two weeks', 'weekly2'],
  monthly: ['monthly', 'every month', 'month'],
  quarterly: ['quarterly', 'every quarter', 'every 3 months', 'quarter', 'monthly3'],
  yearly: ['yearly', 'annually', 'annual', 'every year', 'year'],
};
const REMINDER_WORDS = {
  none: ['', 'none', 'no', 'off'],
  at_due: ['at due', 'at due time', 'on due', 'at time', 'due'],
  '1h': ['1h', '1 hour', '1 hour before', 'hour before', '60m'],
  '1d': ['1d', '1 day', '1 day before', 'day before'],
  '2d': ['2d', '2 days', '2 days before'],
  '1w': ['1w', '1 week', '1 week before', 'week before', '7 days'],
};
const lookup = (table, v) => {
  const n = norm(v);
  return Object.entries(table).find(([, words]) => words.includes(n))?.[0] ?? null;
};

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const pad = (n) => String(n).padStart(2, '0');
const mk = (y, m, d) => { const s = `${y}-${pad(m)}-${pad(d)}`; return isValidDate(s) ? s : null; };

/** Parse a time like "14:30", "2:30 pm", "2pm". */
export function parseTime(v) {
  const m = /^\s*(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*(am|pm|a\.m\.|p\.m\.)?\s*$/i.exec(String(v ?? ''));
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  const ap = m[3]?.toLowerCase()[0];
  if (!m[2] && !ap) return null;
  if (ap === 'p' && h < 12) h += 12;
  if (ap === 'a' && h === 12) h = 0;
  const s = `${pad(h)}:${pad(min)}`;
  return isValidTime(s) ? s : null;
}

/** Parse many date formats. dateFormat: 'auto' | 'dmy' | 'mdy'. Returns { date, time } or null. */
export function parseDate(v, { dateFormat = 'auto', today = new Date() } = {}) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return excelSerialToDate(v);
  let s = String(v).trim();
  if (!s) return null;
  if (/^\d{5}(\.\d+)?$/.test(s)) return excelSerialToDate(Number(s));
  let time = null;
  const tm = /[ T](\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?\s*(?:am|pm)?)(?:Z|[+-]\d{2}:?\d{2})?$/i.exec(s);
  if (tm) { time = parseTime(tm[1].replace(/\.\d+$/, '')); s = s.slice(0, tm.index).trim(); }
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (m) { const d = mk(m[1], m[2], m[3]); return d ? { date: d, time } : null; }
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (m) { const d = mk(m[1], m[2], m[3]); return d ? { date: d, time } : null; }
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(s);
  if (m) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    const a = Number(m[1]); const b = Number(m[2]);
    let order = dateFormat;
    if (order === 'auto') order = a > 12 ? 'dmy' : b > 12 ? 'mdy' : 'dmy';
    const d = order === 'mdy' ? mk(y, a, b) : mk(y, b, a);
    return d ? { date: d, time } : null;
  }
  m = /^(?:[a-z]+,?\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,9})\.?,?\s+(\d{4})$/i.exec(s);
  if (m && MONTHS.includes(m[2].slice(0, 3).toLowerCase())) { const d = mk(m[3], MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1, m[1]); return d ? { date: d, time } : null; }
  m = /^(?:[a-z]+,?\s+)?([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/i.exec(s);
  if (m && MONTHS.includes(m[1].slice(0, 3).toLowerCase())) { const d = mk(m[3], MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1, m[2]); return d ? { date: d, time } : null; }
  // Natural words ("tomorrow", "next friday", "Mar 5") via the quick-add parser.
  const q = parseQuickAdd(s, { today });
  if (q.due_date && !q.title) return { date: q.due_date, time: time ?? q.due_time ?? null };
  return null;
}

/** "2h", "90m", "1.5 hours", "1d" (= 8 working hours), bare number = hours. Returns minutes. */
export function parseDuration(v, { bareUnit = 'hours' } = {}) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Math.round(v * (bareUnit === 'minutes' ? 1 : 60));
  const s = String(v).trim().toLowerCase();
  if (!s) return null;
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s) * (bareUnit === 'minutes' ? 1 : 60));
  const hm = /^(\d{1,3}):(\d{2})$/.exec(s);
  if (hm) return Number(hm[1]) * 60 + Number(hm[2]);
  let total = 0;
  let found = false;
  for (const m of s.matchAll(/(\d+(?:\.\d+)?)\s*(w|wk|wks|weeks?|d|days?|h|hrs?|hours?|m|mins?|minutes?)\b/g)) {
    found = true;
    const n = Number(m[1]);
    const u = m[2][0];
    total += u === 'w' ? n * 5 * 8 * 60 : u === 'd' ? n * 8 * 60 : u === 'h' ? n * 60 : n;
  }
  return found ? Math.round(total) : null;
}

const splitList = (v) => String(v ?? '').split(/[,;|\n]+|\s(?=#)/).map((x) => x.trim().replace(/^#/, '')).filter(Boolean);

/**
 * Normalise one row into task fields.
 * ctx: { users, categories: [{value,label}], dateFormat, defaults, today }
 * Returns { task, errors: [], warnings: [], newOptions: [{kind,label}] }.
 */
export function normalizeRow(row, ctx) {
  const errors = [];
  const warnings = [];
  const newOptions = [];
  const d = ctx.defaults || {};
  const task = {
    title: '', description: '', status: d.status || 'todo', priority: d.priority || 'medium', category: d.category || 'general',
    labels: [], checklist: [], recurrence: 'none', reminder: 'none', assignee_id: d.assignee_id ?? null,
    start_date: null, due_date: null, due_time: null, estimate_minutes: null, spent_minutes: 0, department: '', location: '',
  };
  const opts = { dateFormat: ctx.dateFormat, today: ctx.today ?? new Date() };
  const users = ctx.users || [];

  // A free-text line: let the quick-add parser pick out date, priority, labels, person and repeat.
  if (row.line !== undefined) {
    const q = parseQuickAdd(row.line, { today: opts.today, users, categories: ctx.categories?.map((c) => c.value) });
    task.title = q.title;
    if (q.due_date) task.due_date = q.due_date;
    if (q.due_time) task.due_time = q.due_time;
    if (q.priority) task.priority = q.priority;
    if (q.category) task.category = q.category;
    if (q.labels.length) task.labels = q.labels;
    if (q.assignee_id) task.assignee_id = q.assignee_id;
    if (q.recurrence) task.recurrence = q.recurrence;
  }

  const has = (k) => row[k] !== undefined && row[k] !== null && String(row[k]).trim() !== '';
  const str = (k) => String(row[k] ?? '').trim();

  if (has('title')) task.title = str('title').replace(/\s+/g, ' ');
  if (has('description')) task.description = str('description').slice(0, 5000);
  if (has('status')) {
    const s = lookup(STATUS_WORDS, row.status) ?? (STATUSES.includes(norm(row.status).replace(' ', '_')) ? norm(row.status).replace(' ', '_') : null);
    if (s) task.status = s; else warnings.push(`Unknown status "${str('status')}", using "${task.status}".`);
  }
  if (has('priority')) {
    const p = lookup(PRIORITY_WORDS, row.priority);
    if (p) task.priority = p; else warnings.push(`Unknown priority "${str('priority')}", using "${task.priority}".`);
  }
  if (has('category')) {
    const n = norm(row.category);
    const found = (ctx.categories || []).find((c) => norm(c.value) === n || norm(c.label) === n);
    if (found) task.category = found.value;
    else {
      const label = str('category').slice(0, 40);
      task.category = slug(label);
      newOptions.push({ kind: 'category', label, value: task.category });
      warnings.push(`New category "${label}" will be added.`);
    }
  }
  for (const k of ['start_date', 'due_date']) {
    if (!has(k)) continue;
    const r = parseDate(row[k], opts);
    if (!r) errors.push(`${k === 'due_date' ? 'Due' : 'Start'} date "${str(k)}" is not a date we understand.`);
    else { task[k] = r.date; if (k === 'due_date' && r.time && !has('due_time')) task.due_time = r.time; }
  }
  if (has('due_time')) {
    const t = typeof row.due_time === 'number' ? excelSerialToDate(row.due_time + 25569)?.time ?? null : parseTime(row.due_time);
    if (t) task.due_time = t; else warnings.push(`Time "${str('due_time')}" was ignored (use 14:30 or 2:30 pm).`);
  }
  if (has('assignee')) {
    const v = str('assignee').toLowerCase();
    const active = users.filter((u) => u.active);
    const u = active.find((x) => x.email.toLowerCase() === v)
      || active.find((x) => x.name.toLowerCase() === v)
      || (active.filter((x) => x.name.toLowerCase().split(/\s+/)[0] === v).length === 1 ? active.find((x) => x.name.toLowerCase().split(/\s+/)[0] === v) : null);
    if (u) task.assignee_id = u.id;
    else warnings.push(`No active person matches "${str('assignee')}", left unassigned.`);
  }
  if (has('labels')) {
    const labels = [...new Set([...task.labels, ...splitList(row.labels).map((l) => l.toLowerCase().slice(0, 30))])];
    if (labels.length > 10) warnings.push('Only the first 10 labels were kept.');
    task.labels = labels.slice(0, 10);
  }
  if (has('checklist') && !/^\s*\d+\s*\/\s*\d+\s*$/.test(String(row.checklist))) {
    const items = String(row.checklist).split(/[;|\n]+/).map((x) => x.trim()).filter(Boolean);
    task.checklist = items.slice(0, 50).map((x) => {
      const m = /^\[( |x|X|✓|✔)\]\s*/.exec(x);
      return { text: x.replace(/^\[( |x|X|✓|✔)\]\s*/, '').slice(0, 200), done: !!m && m[1].trim() !== '' };
    }).filter((c) => c.text);
    if (items.length > 50) warnings.push('Only the first 50 checklist items were kept.');
  }
  if (has('recurrence')) {
    const r = lookup(REPEAT_WORDS, row.recurrence);
    if (r && RECURRENCES.includes(r)) task.recurrence = r; else warnings.push(`Unknown repeat "${str('recurrence')}", set to "does not repeat".`);
  }
  if (has('reminder')) {
    const r = lookup(REMINDER_WORDS, row.reminder);
    if (r && REMINDERS.includes(r)) task.reminder = r; else warnings.push(`Unknown reminder "${str('reminder')}" was ignored.`);
  }
  if (has('estimate')) {
    const m = parseDuration(row.estimate, { bareUnit: /min/i.test(ctx.headers?.estimate ?? '') ? 'minutes' : 'hours' });
    if (m === null || m > 100000) warnings.push(`Estimate "${str('estimate')}" was ignored (use 2h, 30m or 1.5).`); else task.estimate_minutes = m || null;
  }
  if (has('spent')) {
    const m = parseDuration(row.spent, { bareUnit: /min/i.test(ctx.headers?.spent ?? '') ? 'minutes' : 'hours' });
    if (m === null || m > 1000000) warnings.push(`Time spent "${str('spent')}" was ignored.`); else task.spent_minutes = m;
  }
  for (const k of ['department', 'location']) if (has(k)) task[k] = str(k).replace(/\s+/g, ' ').slice(0, 60);

  if (!task.title) errors.push('Title is missing.');
  if (task.title.length > 200) errors.push('Title is longer than 200 characters.');
  if (task.start_date && task.due_date && task.start_date > task.due_date) errors.push('Start date is after the due date.');
  if (task.due_time && !task.due_date) { task.due_time = null; warnings.push('Time was ignored because there is no due date.'); }
  if (task.recurrence !== 'none' && !task.due_date) warnings.push('Repeating task without a due date: it will repeat from the day it is completed.');
  return { task, errors, warnings, newOptions };
}

export function slug(label) {
  return String(label).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'custom';
}

/** Turn a parsed file plus a column mapping into plain row objects keyed by field. */
export function rowsFromParsed(parsed, mapping) {
  if (parsed.kind === 'records') return parsed.records;
  return parsed.rows.map((r) => {
    const o = {};
    for (const [i, field] of Object.entries(mapping || {})) {
      if (!FIELDS[field]) continue;
      const v = r[Number(i)];
      if (v === '' || v === null || v === undefined) continue;
      o[field] = o[field] !== undefined && field === 'description' ? `${o[field]}\n${v}` : v;
    }
    return o;
  });
}

export const BUILTIN_CATEGORY_LABELS = { general: 'General', it: 'IT', hr: 'HR', finance: 'Finance', office: 'Office', security: 'Security' };
export const builtinCategories = () => CATEGORIES.map((c) => ({ value: c, label: BUILTIN_CATEGORY_LABELS[c] }));
export { PRIORITIES };
