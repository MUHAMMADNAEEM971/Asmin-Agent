// Extra import formats, so almost any file with a task list can be imported:
//   Old Excel (.xls, BIFF8) and old Word (.doc, Word 97–2003), read from their OLE2 container.
//   OpenDocument spreadsheet and text (.ods, .odt), PowerPoint (.pptx), RTF, HTML pages, XML
//   (Excel 2003 XML or any list of records), email (.eml), and text in any common encoding
//   (UTF-8, UTF-16 as Excel's "Unicode text" export, Windows-1252).
// Every reader returns either a table (array of rows, first row = header) or plain text lines;
// importer.js turns those into tasks. Nothing here runs code from the file or fetches anything.
import { loadZip } from './xlsx.js';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', bull: '•', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };
export const decodeEntities = (s) => String(s)
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeChar(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => safeChar(Number(d)))
  .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
const safeChar = (n) => (n > 0 && n < 0x110000 && !(n >= 0xd800 && n < 0xe000) ? String.fromCodePoint(n) : '');
const xmlText = (frag) => decodeEntities(String(frag).replace(/<[^>]+>/g, ''));

// ---------------- text encodings ----------------
const CP1252 = { 0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡', 0x88: 'ˆ', 0x89: '‰', 0x8a: 'Š', 0x8b: '‹', 0x8c: 'Œ', 0x8e: 'Ž', 0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—', 0x98: '˜', 0x99: '™', 0x9a: 'š', 0x9b: '›', 0x9c: 'œ', 0x9e: 'ž', 0x9f: 'Ÿ' };
export const cp1252 = (bytes) => { let s = ''; for (const b of bytes) s += CP1252[b] ?? String.fromCharCode(b); return s; };

/** Decode a text file: UTF-16 (with or without BOM), UTF-8, else Windows-1252. */
export function decodeText(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  if (buf[0] === 0xfe && buf[1] === 0xff) { const b = Buffer.from(buf.subarray(2)); b.swap16?.(); return b.toString('utf16le'); }
  // UTF-16LE without BOM: every second byte is zero in ASCII-heavy text.
  const probe = buf.subarray(0, Math.min(buf.length, 400));
  let zeroOdd = 0;
  for (let i = 1; i < probe.length; i += 2) if (probe[i] === 0) zeroOdd += 1;
  if (probe.length >= 8 && zeroOdd > probe.length / 2 * 0.6) return buf.toString('utf16le');
  const utf8 = buf.toString('utf8');
  if (!utf8.includes('\uFFFD')) return utf8.replace(/^\uFEFF/, '');
  return cp1252(buf);
}
/** True when the bytes look like text (no NULs, few control characters). */
export function looksLikeText(buf) {
  const s = decodeText(buf.subarray(0, 8192));
  if (!s.length) return false;
  let bad = 0;
  for (const ch of s) { const c = ch.codePointAt(0); if (c === 0 || (c < 32 && c !== 9 && c !== 10 && c !== 13 && c !== 12)) bad += 1; }
  return bad / s.length < 0.01;
}
/** The largest block of tab-separated lines with the same column count (a table in a document, or
 * Excel's "Text/Unicode text" export) → rows, else null. Title lines above the table are skipped. */
export function tabTable(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  let best = null;
  for (let i = 0; i < lines.length;) {
    const n = lines[i].split('\t').length;
    let j = i + 1;
    while (j < lines.length && lines[j].split('\t').length === n) j += 1;
    if (n >= 2 && j - i >= 2 && (!best || j - i > best.length)) best = lines.slice(i, j);
    i = j;
  }
  return best && best.map((l) => l.split('\t').map((c) => c.replace(/^"(.*)"$/s, '$1').replace(/""/g, '"').trim()));
}

// ---------------- OLE2 compound files (.xls, .doc) ----------------
const OLE_SIG = 'd0cf11e0a1b11ae1';
export const isOle = (buf) => buf.length > 512 && buf.subarray(0, 8).toString('hex') === OLE_SIG;
const FREE = 0xffffffff; const END = 0xfffffffe;

/** Read the named streams of an OLE2 file. Returns Map(name → Buffer). */
export function readOle(buf) {
  if (!isOle(buf)) throw new Error('not an OLE file');
  const secSize = 1 << buf.readUInt16LE(0x1e);
  const miniSize = 1 << buf.readUInt16LE(0x20);
  if (secSize !== 512 && secSize !== 4096) throw new Error('bad sector size');
  const sector = (id) => {
    const off = (id + 1) * secSize;
    if (off + secSize > buf.length) throw new Error('truncated');
    return buf.subarray(off, off + secSize);
  };
  // FAT sector list: 109 in the header, then the DIFAT chain.
  const fatIds = [];
  for (let i = 0; i < 109; i += 1) { const id = buf.readUInt32LE(0x4c + i * 4); if (id !== FREE && id !== END) fatIds.push(id); }
  let difat = buf.readUInt32LE(0x44);
  for (let guard = 0; difat !== END && difat !== FREE && guard < 10000; guard += 1) {
    const s = sector(difat);
    for (let i = 0; i < secSize / 4 - 1; i += 1) { const id = s.readUInt32LE(i * 4); if (id !== FREE && id !== END) fatIds.push(id); }
    difat = s.readUInt32LE(secSize - 4);
  }
  const fat = [];
  for (const id of fatIds) { const s = sector(id); for (let i = 0; i < secSize / 4; i += 1) fat.push(s.readUInt32LE(i * 4)); }
  const chain = (start, table) => {
    const out = [];
    const seen = new Set();
    for (let id = start; id !== END && id !== FREE && id < table.length; id = table[id]) {
      if (seen.has(id)) throw new Error('loop in file');
      seen.add(id); out.push(id);
    }
    return out;
  };
  const readChain = (start) => Buffer.concat(chain(start, fat).map(sector));
  const dir = readChain(buf.readUInt32LE(0x30));
  const entries = [];
  for (let off = 0; off + 128 <= dir.length; off += 128) {
    const nameLen = dir.readUInt16LE(off + 0x40);
    const type = dir[off + 0x42];
    if (!type || nameLen < 2) continue;
    entries.push({ name: dir.subarray(off, off + nameLen - 2).toString('utf16le'), type, start: dir.readUInt32LE(off + 0x74), size: dir.readUInt32LE(off + 0x78) });
  }
  const root = entries.find((e) => e.type === 5);
  const cutoff = buf.readUInt32LE(0x38) || 4096;
  let miniFat = null; let miniStream = null;
  const streams = new Map();
  for (const e of entries) {
    if (e.type !== 2) continue;
    let data;
    if (e.size < cutoff) {
      if (!miniFat) {
        const mf = buf.readUInt32LE(0x3c);
        const raw = mf === END || mf === FREE ? Buffer.alloc(0) : readChain(mf);
        miniFat = []; for (let i = 0; i + 4 <= raw.length; i += 4) miniFat.push(raw.readUInt32LE(i));
        miniStream = root ? readChain(root.start) : Buffer.alloc(0);
      }
      data = Buffer.concat(chain(e.start, miniFat).map((id) => miniStream.subarray(id * miniSize, (id + 1) * miniSize)));
    } else data = readChain(e.start);
    streams.set(e.name, data.subarray(0, e.size));
  }
  return streams;
}

// ---------------- old Excel (.xls, BIFF8) ----------------
const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);
const isDateFormat = (code) => {
  const c = String(code).replace(/"[^"]*"|\[[^\]]*\]|\\./g, '').toLowerCase();
  return /[dmy]/.test(c) && !/^[#0.,%\s]*$/.test(c);
};
const serialToIso = (n) => {
  if (!(n > 0 && n < 2958466)) return n;
  const ms = Math.round((n - 25569) * 86400000);
  const iso = new Date(ms).toISOString();
  return iso.slice(11, 16) === '00:00' ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
};
const rkValue = (rk) => {
  let v;
  if (rk & 2) v = rk >> 2;
  else { const b = Buffer.alloc(8); b.writeUInt32LE(0, 0); b.writeUInt32LE(rk & 0xfffffffc, 4); v = b.readDoubleLE(0); }
  return rk & 1 ? v / 100 : v;
};

/** First worksheet with data in an .xls file → rows of cell values (strings, numbers, ISO dates). */
export function readXls(buf) {
  return readXlsSheets(buf).find((x) => x.rows.length >= 2)?.rows ?? [];
}
/** Every worksheet of an .xls file → [{ name, rows }]. */
export function readXlsSheets(buf) {
  const streams = readOle(buf);
  const wb = streams.get('Workbook') ?? streams.get('WORKBOOK') ?? streams.get('workbook');
  if (!wb) {
    if (streams.has('Book')) throw new Error('This is a very old Excel file (Excel 5/95). Open it in Excel and save it as .xlsx, then import it.');
    throw new Error('This .xls file has no workbook inside.');
  }
  // Split into records; CONTINUE (0x3C) parts stay attached to the record before them.
  const recs = [];
  for (let off = 0; off + 4 <= wb.length;) {
    const type = wb.readUInt16LE(off); const len = wb.readUInt16LE(off + 2);
    const data = wb.subarray(off + 4, off + 4 + len);
    if (type === 0x3c && recs.length) recs[recs.length - 1].cont.push(data);
    else recs.push({ type, data, pos: off, cont: [] });
    off += 4 + len;
  }
  if (recs.some((r) => r.type === 0x2f)) throw new Error('This Excel file is password-protected. Remove the password in Excel, then import it.');
  // Shared strings (may run over CONTINUE records; each part starts with a new flags byte mid-string).
  const sst = [];
  const sstRec = recs.find((r) => r.type === 0xfc);
  if (sstRec) {
    const parts = [sstRec.data, ...sstRec.cont];
    let p = 0; let off = 8;
    const need = () => { if (off >= parts[p].length) { p += 1; off = 0; if (p >= parts.length) throw new Error('end'); } };
    const u8 = () => { need(); return parts[p][off++]; };
    const u16 = () => u8() | (u8() << 8);
    const u32 = () => (u16() | (u16() << 16)) >>> 0;
    const total = sstRec.data.readUInt32LE(4);
    try {
      for (let i = 0; i < total; i += 1) {
        let cch = u16(); let flags = u8();
        const rich = flags & 8 ? u16() : 0;
        const ext = flags & 4 ? u32() : 0;
        let s = '';
        while (cch > 0) {
          if (off >= parts[p].length) { p += 1; off = 0; if (p >= parts.length) throw new Error('end'); flags = parts[p][off++]; }
          const wide = flags & 1;
          const avail = Math.floor((parts[p].length - off) / (wide ? 2 : 1));
          const take = Math.min(cch, avail);
          const bytes = parts[p].subarray(off, off + take * (wide ? 2 : 1));
          s += wide ? bytes.toString('utf16le') : cp1252(bytes);
          off += bytes.length; cch -= take;
          if (take === 0 && cch > 0) { p += 1; off = 0; if (p >= parts.length) throw new Error('end'); flags = parts[p][off++]; }
        }
        for (let k = 0; k < rich * 4 + ext; k += 1) u8();
        sst.push(s);
      }
    } catch { /* keep what was read */ }
  }
  // Number formats: which cell styles are dates.
  const formats = new Map();
  for (const r of recs.filter((x) => x.type === 0x41e)) {
    const id = r.data.readUInt16LE(0); const cch = r.data.readUInt16LE(2); const wide = r.data[4] & 1;
    const bytes = r.data.subarray(5, 5 + cch * (wide ? 2 : 1));
    formats.set(id, wide ? bytes.toString('utf16le') : cp1252(bytes));
  }
  const xfDate = recs.filter((x) => x.type === 0xe0).map((r) => {
    const f = r.data.readUInt16LE(2);
    return BUILTIN_DATE_FORMATS.has(f) || (formats.has(f) && isDateFormat(formats.get(f)));
  });
  const str16 = (d, o) => { const cch = d.readUInt16LE(o); const wide = d[o + 2] & 1; const b = d.subarray(o + 3, o + 3 + cch * (wide ? 2 : 1)); return wide ? b.toString('utf16le') : cp1252(b); };
  // Sheets in order; read each worksheet substream until one has at least two rows.
  const sheetName = (d) => { const cch = d[6]; const wide = d[7] & 1; const b = d.subarray(8, 8 + cch * (wide ? 2 : 1)); return wide ? b.toString('utf16le') : cp1252(b); };
  const sheets = recs.filter((r) => r.type === 0x85 && (r.data[5] ?? 0) === 0).map((r) => ({ pos: r.data.readUInt32LE(0), name: sheetName(r.data) }));
  const result = [];
  for (const { pos, name } of sheets.length ? sheets : [{ pos: null, name: 'Sheet1' }]) {
    let i = pos === null ? recs.findIndex((r, k) => k > 0 && r.type === 0x809) : recs.findIndex((r) => r.pos === pos);
    if (i < 0) continue;
    const cells = new Map();
    const put = (row, col, v, xf) => {
      if (row > 5000 || col > 100) return;
      if (!cells.has(row)) cells.set(row, []);
      cells.get(row)[col] = typeof v === 'number' && xfDate[xf] ? serialToIso(v) : v;
    };
    let pendingFormula = null;
    for (i += 1; i < recs.length && recs[i].type !== 0x0a; i += 1) {
      const { type, data: d } = recs[i];
      if (d.length < 6 && type !== 0x207) continue;
      if (type === 0xfd) put(d.readUInt16LE(0), d.readUInt16LE(2), sst[d.readUInt32LE(6)] ?? '', 0);
      else if (type === 0x203) put(d.readUInt16LE(0), d.readUInt16LE(2), d.readDoubleLE(6), d.readUInt16LE(4));
      else if (type === 0x27e) put(d.readUInt16LE(0), d.readUInt16LE(2), rkValue(d.readUInt32LE(6)), d.readUInt16LE(4));
      else if (type === 0xbd) {
        const row = d.readUInt16LE(0); const first = d.readUInt16LE(2);
        for (let k = 0, o = 4; o + 6 <= d.length - 2; k += 1, o += 6) put(row, first + k, rkValue(d.readUInt32LE(o + 2)), d.readUInt16LE(o));
      } else if (type === 0x204) put(d.readUInt16LE(0), d.readUInt16LE(2), str16(d, 6), 0);
      else if (type === 0x205) put(d.readUInt16LE(0), d.readUInt16LE(2), d[7] ? '' : (d[6] ? 'TRUE' : 'FALSE'), 0);
      else if (type === 0x06) {
        const row = d.readUInt16LE(0); const col = d.readUInt16LE(2); const xf = d.readUInt16LE(4);
        if (d.readUInt16LE(12) === 0xffff) {
          if (d[6] === 0) pendingFormula = { row, col };
          else if (d[6] === 1) put(row, col, d[8] ? 'TRUE' : 'FALSE', 0);
        } else put(row, col, d.readDoubleLE(6), xf);
      } else if (type === 0x207 && pendingFormula) { put(pendingFormula.row, pendingFormula.col, str16(d, 0), 0); pendingFormula = null; }
    }
    const rows = [...cells.keys()].sort((a, b) => a - b).map((r) => Array.from(cells.get(r), (v) => (v === undefined ? '' : v)));
    result.push({ name, rows });
    if (result.length >= 30) break;
  }
  return result;
}

// ---------------- old Word (.doc, Word 97–2003) ----------------
/** Main text of a .doc file. Tables come back as tab-separated lines. */
export function readDoc(buf) {
  const streams = readOle(buf);
  const wd = streams.get('WordDocument');
  if (!wd || wd.length < 0x1aa) throw new Error('This .doc file has no document inside.');
  if (wd.readUInt16LE(0) !== 0xa5ec) throw new Error('This .doc file is from a very old Word version. Save it as .docx or PDF, then import it.');
  const flags = wd.readUInt16LE(0x0a);
  if (flags & 0x0100) throw new Error('This Word file is password-protected. Remove the password in Word, then import it.');
  const table = streams.get(flags & 0x0200 ? '1Table' : '0Table');
  const ccpText = wd.readUInt32LE(0x4c);
  const fcClx = wd.readUInt32LE(0x1a2); const lcbClx = wd.readUInt32LE(0x1a6);
  let text = '';
  if (table && lcbClx && fcClx + lcbClx <= table.length) {
    const clx = table.subarray(fcClx, fcClx + lcbClx);
    let o = 0;
    while (o < clx.length && clx[o] === 0x01) o += 3 + clx.readUInt16LE(o + 1);
    if (clx[o] !== 0x02) throw new Error('This .doc file could not be read.');
    const lcb = clx.readUInt32LE(o + 1);
    const plc = clx.subarray(o + 5, o + 5 + lcb);
    const n = (lcb - 4) / 12;
    for (let i = 0; i < n; i += 1) {
      const cpStart = plc.readUInt32LE(i * 4); const cpEnd = plc.readUInt32LE((i + 1) * 4);
      if (cpStart >= ccpText) break;
      const count = Math.min(cpEnd, ccpText) - cpStart;
      const fcRaw = plc.readUInt32LE((n + 1) * 4 + i * 8 + 2);
      if (fcRaw & 0x40000000) { const fc = (fcRaw & 0x3fffffff) / 2; text += cp1252(wd.subarray(fc, fc + count)); }
      else text += wd.subarray(fcRaw, fcRaw + count * 2).toString('utf16le');
    }
  } else {
    // Simple (non-complex) file: the text starts at fcMin.
    const fcMin = wd.readUInt32LE(0x18);
    text = cp1252(wd.subarray(fcMin, fcMin + ccpText));
  }
  return cleanWordText(text);
}
/** Word's special characters: fields keep their shown result; cells and rows become tabs and lines. */
function cleanWordText(t) {
  let out = ''; let depth = 0; const inCode = [];
  for (const ch of t) {
    const c = ch.charCodeAt(0);
    if (c === 0x13) { depth += 1; inCode[depth] = true; continue; }
    if (c === 0x14) { inCode[depth] = false; continue; }
    if (c === 0x15) { depth = Math.max(0, depth - 1); continue; }
    if (depth && inCode[depth]) continue;
    if (c === 0x0d || c === 0x0b || c === 0x0c) out += '\n';
    else if (c === 0x07) out += '\t\u0007';
    else if (c === 0x09 || c >= 0x20) out += ch;
  }
  // A row ends with an empty cell mark: "a\t\u0007b\t\u0007\n\t\u0007" → "a\tb\n".
  // Each cell ends with a mark; an empty cell right after another mark ends the row.
  return out.replace(/\t\u0007\t\u0007\n?/g, '\n').replace(/\t\u0007/g, '\t').replace(/\u0007/g, '')
    .split('\n').map((l) => l.replace(/\t+$/, '')).join('\n');
}

// ---------------- OpenDocument (.ods, .odt) and PowerPoint (.pptx) ----------------
const odfParagraph = (frag) => xmlText(String(frag).replace(/<text:tab\s*\/>/g, ' ').replace(/<text:s(?:\s[^>]*)?\/>/g, ' ').replace(/<text:line-break\s*\/>/g, '\n'));
function odfTables(xml, { named = false } = {}) {
  return [...xml.matchAll(/<table:table\b([^>]*)>([\s\S]*?)<\/table:table>/g)].map((t) => {
    const rows = [];
    for (const r of t[2].matchAll(/<table:table-row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/table:table-row>)/g)) {
      const row = [];
      for (const c of (r[2] ?? '').matchAll(/<table:(?:covered-)?table-cell\b([^>]*?)(?:\/>|>([\s\S]*?)<\/table:(?:covered-)?table-cell>)/g)) {
        const attrs = c[1];
        const rep = Math.min(Number(/number-columns-repeated="(\d+)"/.exec(attrs)?.[1] ?? 1), 100);
        const date = /office:date-value="([^"]+)"/.exec(attrs)?.[1];
        const val = date ? date.replace('T00:00:00', '').replace('T', ' ').slice(0, 16)
          : [...(c[2] ?? '').matchAll(/<text:p\b[^>]*>([\s\S]*?)<\/text:p>|<text:p\b[^>]*\/>/g)].map((p) => odfParagraph(p[1] ?? '')).join('\n');
        for (let k = 0; k < rep && row.length < 100; k += 1) row.push(val);
      }
      while (row.length && row[row.length - 1] === '') row.pop();
      const rep = Math.min(Number(/number-rows-repeated="(\d+)"/.exec(r[1])?.[1] ?? 1), row.length ? 50 : 1);
      if (row.length) for (let k = 0; k < rep; k += 1) rows.push(row);
      if (rows.length > 6000) break;
    }
    return named ? { name: decodeEntities(/table:name="([^"]*)"/.exec(t[1])?.[1] ?? 'Sheet'), rows } : rows;
  });
}
/** Every sheet of an .ods file → [{ name, rows }]. */
export async function readOdsSheets(buf) {
  const zip = await loadZip(buf);
  const xml = await zip.file('content.xml')?.async('string');
  if (!xml) throw new Error('This OpenDocument file has no content.');
  return odfTables(xml, { named: true }).slice(0, 30);
}
export async function readOds(buf) {
  const zip = await loadZip(buf);
  const xml = await zip.file('content.xml')?.async('string');
  if (!xml) throw new Error('This OpenDocument file has no content.');
  return odfTables(xml).find((t) => t.length >= 2) ?? [];
}
/** .odt → { table } when it has a task table, else { text }. */
export async function readOdt(buf) {
  const zip = await loadZip(buf);
  const xml = await zip.file('content.xml')?.async('string');
  if (!xml) throw new Error('This OpenDocument file has no content.');
  const body = xml.slice(xml.indexOf('<office:text'));
  // Paragraph styles that are headings or titles, directly or through their parent style.
  const headingStyles = new Set([...xml.matchAll(/<style:style\b[^>]*style:name="([^"]+)"[^>]*>/g)]
    .filter((m) => /style:parent-style-name="(Heading|Title|Subtitle)[^"]*"/.test(m[0]) || /^(Heading|Title)/.test(m[1])).map((m) => m[1]));
  const isHeading = (tag, attrs) => tag === 'h' || headingStyles.has(/text:style-name="([^"]+)"/.exec(attrs)?.[1]);
  const tables = odfTables(body).sort((a, b) => b.length - a.length);
  const lines = [];
  const noTables = body.replace(/<table:table\b[\s\S]*?<\/table:table>/g, '');
  for (const m of noTables.matchAll(/<text:list-item\b[^>]*>([\s\S]*?)<\/text:list-item>|<text:(p|h)\b([^>]*)>([\s\S]*?)<\/text:\2>/g)) {
    if (m[1] !== undefined) for (const p of m[1].matchAll(/<text:(p|h)\b[^>]*>([\s\S]*?)<\/text:\1>/g)) lines.push(`- ${odfParagraph(p[2])}`);
    else lines.push(isHeading(m[2], m[3]) ? `# ${odfParagraph(m[4])}` : odfParagraph(m[4]));
  }
  return { tables, text: lines.join('\n') };
}
export async function readPptx(buf) {
  const zip = await loadZip(buf);
  const slides = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)[1]) - Number(/(\d+)\.xml$/.exec(b)[1]));
  if (!slides.length) throw new Error('This PowerPoint file has no slides.');
  const lines = [];
  for (const name of slides.slice(0, 300)) {
    const xml = await zip.file(name).async('string');
    for (const sp of xml.matchAll(/<p:sp>([\s\S]*?)<\/p:sp>/g)) {
      const title = /<p:ph[^>]*type="(title|ctrTitle|subTitle)"/.test(sp[1]);
      for (const p of sp[1].matchAll(/<a:p>([\s\S]*?)<\/a:p>|<a:p\s[^>]*>([\s\S]*?)<\/a:p>/g)) {
        const frag = p[1] ?? p[2] ?? '';
        const t = [...frag.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((x) => decodeEntities(x[1])).join('');
        if (t.trim()) lines.push(title ? `# ${t}` : /<a:buChar|lvl="[1-9]"/.test(frag) ? `- ${t}` : t);
      }
    }
    lines.push('');
  }
  return lines.join('\n');
}

// ---------------- RTF ----------------
/** Plain text of an RTF document. Table cells become tabs, rows become lines. */
export function readRtf(text) {
  if (!/^\{\\rtf/.test(text.trimStart())) throw new Error('This is not an RTF file.');
  const SKIP = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'header', 'footer', 'headerl', 'headerr', 'footerl', 'footerr', 'themedata', 'colorschememapping', 'latentstyles', 'datastore', 'xmlnstbl', 'listtable', 'listoverridetable', 'rsidtbl', 'generator', 'filetbl', 'revtbl', 'object', 'fldinst']);
  let out = ''; let skipDepth = 0; let depth = 0; let uc = 1; let skipChars = 0;
  const stack = [];
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === '{') { stack.push({ skipDepth, uc }); depth += 1; if (text[i + 1] === '\\' && text[i + 2] === '*') { if (!skipDepth) skipDepth = depth; } continue; }
    if (c === '}') { const s = stack.pop(); if (skipDepth === depth) skipDepth = 0; depth -= 1; if (s) uc = s.uc; continue; }
    if (c === '\\') {
      const n = text[i + 1];
      if (n === '\\' || n === '{' || n === '}') { if (!skipDepth) out += n; i += 1; continue; }
      if (n === "'") { if (!skipDepth) { if (skipChars) skipChars -= 1; else out += cp1252([parseInt(text.substr(i + 2, 2), 16)]); } i += 3; continue; }
      if (n === '~') { if (!skipDepth) out += ' '; i += 1; continue; }
      if (n === '\n' || n === '\r') { if (!skipDepth) out += '\n'; i += 1; continue; }
      const m = /^([a-z]{1,32})(-?\d{1,10})? ?/i.exec(text.slice(i + 1, i + 45));
      if (!m) { i += 1; continue; }
      i += m[0].length;
      const word = m[1]; const arg = m[2] === undefined ? null : Number(m[2]);
      if (SKIP.has(word) && !skipDepth) { skipDepth = depth; continue; }
      if (skipDepth) continue;
      if (word === 'par' || word === 'line' || word === 'row' || word === 'sect' || word === 'page') out += '\n';
      else if (word === 'tab' || word === 'cell') out += '\t';
      else if (word === 'uc') uc = arg ?? 1;
      else if (word === 'u' && arg !== null) { out += safeChar(arg < 0 ? arg + 65536 : arg); skipChars = uc; }
      else if (word === 'emdash') out += '—';
      else if (word === 'endash') out += '–';
      else if (word === 'bullet') out += '•';
      continue;
    }
    if (c === '\r' || c === '\n') continue;
    if (skipDepth) continue;
    if (skipChars) { skipChars -= 1; continue; }
    out += c;
  }
  return out.split('\n').map((l) => l.replace(/\t+$/, '')).join('\n');
}

// ---------------- HTML ----------------
/** HTML page → { tables, text }. */
export function readHtml(html) {
  const clean = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|head|noscript|template)\b[\s\S]*?<\/\1>/gi, '');
  const cellText = (s) => decodeEntities(s.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')).replace(/[ \t\u00a0]+/g, ' ').trim();
  const tables = [...clean.matchAll(/<table\b[\s\S]*?<\/table>/gi)].map((t) => [...t[0].matchAll(/<tr\b[\s\S]*?<\/tr>/gi)]
    .map((r) => [...r[0].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) => cellText(c[1]))).filter((r) => r.some(Boolean)));
  const text = decodeEntities(clean.replace(/<table\b[\s\S]*?<\/table>/gi, '\n')
    .replace(/<h[1-6]\b[^>]*>/gi, '\n# ').replace(/<li\b[^>]*>/gi, '\n- ').replace(/<input\b[^>]*type=["']?checkbox[^>]*checked[^>]*>/gi, '[x] ')
    .replace(/<(br|\/p|\/div|\/h[1-6]|\/li|\/tr|\/ul|\/ol|p|div)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')).split('\n').map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim()).filter((l) => l && l !== '-' && l !== '#').join('\n');
  return { tables, text };
}

// ---------------- XML ----------------
/** Excel 2003 XML, or any XML with a repeated record element → rows (header first). */
export function readXml(xml) {
  const body = xml.replace(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[\s\S]*?>/g, '');
  if (/urn:schemas-microsoft-com:office:spreadsheet/.test(body) || /<(ss:)?Worksheet\b/.test(body)) {
    const ws = /<(?:ss:)?Table\b[\s\S]*?<\/(?:ss:)?Table>/.exec(body)?.[0] ?? '';
    const rows = [];
    for (const r of ws.matchAll(/<(?:ss:)?Row\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:ss:)?Row>)/g)) {
      const row = [];
      for (const c of (r[1] ?? '').matchAll(/<(?:ss:)?Cell\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:ss:)?Cell>)/g)) {
        const idx = /ss:Index="(\d+)"/.exec(c[1]);
        if (idx) while (row.length < Math.min(Number(idx[1]) - 1, 100)) row.push('');
        const data = /<(?:ss:)?Data\b([^>]*)>([\s\S]*?)<\/(?:ss:)?Data>/.exec(c[2] ?? '');
        let v = data ? xmlText(data[2]) : '';
        if (data && /DateTime/.test(data[1])) v = v.replace(/T00:00:00(\.000)?$/, '').replace('T', ' ').slice(0, 16);
        row.push(v);
      }
      if (row.some((x) => x !== '')) rows.push(row);
    }
    return rows;
  }
  // Generic: the element that repeats most and has child elements or attributes is one record.
  const counts = {};
  for (const m of body.matchAll(/<([A-Za-z_][\w.:-]*)(\s[^>]*)?>/g)) counts[m[1]] = (counts[m[1]] ?? 0) + 1;
  const candidates = Object.entries(counts).filter(([, n]) => n >= 1).sort((a, b) => b[1] - a[1]);
  for (const [tag] of candidates) {
    const esc = tag.replace(/[.:-]/g, (ch) => `\\${ch}`);
    const recs = [...body.matchAll(new RegExp(`<${esc}(\\s[^>]*)?>([\\s\\S]*?)</${esc}>`, 'g'))]
      .map((m) => {
        const rec = {};
        for (const a of (m[1] ?? '').matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) if (!a[1].startsWith('xmlns')) rec[a[1]] = decodeEntities(a[2]);
        for (const c of m[2].matchAll(/<([A-Za-z_][\w.:-]*)(?:\s[^>]*)?>([^<]*)<\/\1>/g)) rec[c[1]] = decodeEntities(c[2]).trim();
        return rec;
      }).filter((r) => Object.keys(r).length >= 1);
    if (recs.length >= 1 && recs.some((r) => Object.keys(r).length >= 2)) {
      const cols = [...new Set(recs.flatMap((r) => Object.keys(r)))].slice(0, 100);
      return [cols, ...recs.map((r) => cols.map((c) => r[c] ?? ''))];
    }
  }
  return [];
}

// ---------------- email (.eml) ----------------
const qp = (s) => Buffer.from(s.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
const decodeWord = (s) => s.replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (_, cs, enc, txt) => {
  const b = enc.toLowerCase() === 'b' ? Buffer.from(txt, 'base64') : qp(txt.replace(/_/g, ' '));
  return /utf-?8/i.test(cs) ? b.toString('utf8') : cp1252(b);
});
/** An email: its plain-text (or HTML) body as lines; the subject when the body has nothing. */
export function readEml(raw) {
  const split = (msg) => { const i = msg.search(/\r?\n\r?\n/); return i < 0 ? [msg, ''] : [msg.slice(0, i), msg.slice(i).replace(/^\r?\n\r?\n/, '')]; };
  const headersOf = (h) => {
    const out = {};
    for (const line of h.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) { const m = /^([\w-]+):\s*(.*)$/.exec(line); if (m) out[m[1].toLowerCase()] = m[2]; }
    return out;
  };
  const decodePart = (headers, body) => {
    const enc = (headers['content-transfer-encoding'] ?? '').toLowerCase();
    const charset = /charset="?([\w-]+)/i.exec(headers['content-type'] ?? '')?.[1] ?? 'utf-8';
    const bytes = enc === 'base64' ? Buffer.from(body.replace(/\s+/g, ''), 'base64') : enc === 'quoted-printable' ? qp(body) : Buffer.from(body, 'latin1');
    return /utf-?8/i.test(charset) || enc === '' ? bytes.toString('utf8') : cp1252(bytes);
  };
  const find = (msg, depth = 0) => {
    const [h, body] = split(msg);
    const headers = headersOf(h);
    const type = (headers['content-type'] ?? 'text/plain').toLowerCase();
    if (type.startsWith('multipart/') && depth < 5) {
      const boundary = /boundary="?([^";]+)"?/i.exec(headers['content-type'])?.[1];
      if (!boundary) return null;
      const parts = body.split(`--${boundary}`).slice(1).filter((p) => !p.startsWith('--'));
      const found = parts.map((p) => find(p.replace(/^\r?\n/, ''), depth + 1)).filter(Boolean);
      return found.find((f) => f.type === 'plain') ?? found.find((f) => f.type === 'html') ?? null;
    }
    if (/attachment/i.test(headers['content-disposition'] ?? '')) return null;
    if (type.startsWith('text/plain')) return { type: 'plain', text: decodePart(headers, body) };
    if (type.startsWith('text/html')) return { type: 'html', text: readHtml(decodePart(headers, body)).text };
    return null;
  };
  const [h] = split(raw);
  const subject = decodeWord(headersOf(h).subject ?? '').trim();
  const part = find(raw);
  // Drop quoted replies and the signature.
  const lines = (part?.text ?? '').split(/\r?\n/);
  const sig = lines.findIndex((l) => /^-- ?$/.test(l) || /^On .+ wrote:$/.test(l.trim()));
  const body = (sig >= 0 ? lines.slice(0, sig) : lines).filter((l) => !/^\s*>/.test(l)).join('\n').trim();
  return { subject, body };
}
