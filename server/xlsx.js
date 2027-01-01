// Minimal, dependency-light Excel (.xlsx) reader and writer built on JSZip.
// Reader: first non-empty worksheet -> array of rows (arrays of strings/numbers/booleans),
// or every worksheet with its name (readXlsxSheets).
// Writer: one worksheet with a bold, frozen header row, column widths and auto filter.
import JSZip from 'jszip';

const MAX_UNZIPPED = 60 * 1024 * 1024; // zip-bomb guard: refuse files that expand beyond 60 MB

const decode = (s) => s
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#x([0-9a-f]+);/gi, (_, x) => String.fromCodePoint(parseInt(x, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&amp;/g, '&');
const esc = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  // XML 1.0 forbids most control characters; drop them instead of producing a broken file.
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');

/** Load a zip and refuse archives whose declared uncompressed size is too large. */
export async function loadZip(buffer) {
  let zip;
  try { zip = await JSZip.loadAsync(buffer); } catch { throw new Error('The file is damaged or is not a valid Office file.'); }
  let total = 0;
  zip.forEach((_, f) => { total += f._data?.uncompressedSize ?? 0; });
  if (total > MAX_UNZIPPED) throw new Error('The file is too large once unpacked.');
  return zip;
}

// "AB12" -> 27 (zero-based column index)
function colIndex(ref) {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? 'A';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
function colName(i) {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

// Text of a <si> or <is> node: concatenates all <t> runs (rich text), ignoring phonetic <rPh>.
const runText = (xml) => decode((xml.replace(/<rPh[\s\S]*?<\/rPh>/g, '').match(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g) || [])
  .map((t) => t.replace(/^<t(?:\s[^>]*)?>/, '').replace(/<\/t>$/, '')).join(''));

async function sharedStrings(zip) {
  const strings = [];
  const sst = zip.file('xl/sharedStrings.xml');
  if (sst) {
    const xml = await sst.async('string');
    for (const m of xml.matchAll(/<si>([\s\S]*?)<\/si>/g)) strings.push(runText(m[1]));
  }
  return strings;
}

function parseSheet(xml, strings, { maxRows, maxCols }) {
  const rows = [];
  for (const rm of xml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    if (rows.length >= maxRows + 1) break;
    const row = [];
    for (const cm of (rm[1] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1];
      const inner = cm[2] || '';
      const ref = /\br="([A-Z]+)\d+"/.exec(attrs)?.[1];
      const idx = ref ? colIndex(ref) : row.length;
      if (idx >= maxCols) continue;
      const type = /\bt="(\w+)"/.exec(attrs)?.[1];
      const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
      let val = '';
      if (type === 's') val = strings[Number(v)] ?? '';
      else if (type === 'inlineStr') val = runText(inner);
      else if (type === 'str' || type === 'e') val = v !== undefined ? decode(v) : '';
      else if (type === 'b') val = v === '1';
      else if (v !== undefined) val = Number(v);
      while (row.length < idx) row.push('');
      row[idx] = val;
    }
    rows.push(row);
  }
  return rows;
}

const sheetFilesOf = (zip) => Object.keys(zip.files).filter((f) => /^xl\/worksheets\/sheet\d+\.xml$/.test(f))
  .sort((a, b) => Number(a.match(/(\d+)\.xml$/)[1]) - Number(b.match(/(\d+)\.xml$/)[1]));

export async function readXlsx(buffer, { maxRows = 5000, maxCols = 100 } = {}) {
  const zip = await loadZip(buffer);
  const strings = await sharedStrings(zip);
  const sheetFiles = sheetFilesOf(zip);
  if (!sheetFiles.length) throw new Error('No worksheet found in this Excel file.');
  for (const file of sheetFiles) {
    const rows = parseSheet(await zip.file(file).async('string'), strings, { maxRows, maxCols });
    const nonEmpty = rows.filter((r) => r.some((c) => c !== '' && c !== null));
    if (nonEmpty.length) return nonEmpty;
  }
  return [];
}

/**
 * Every worksheet, in the order the workbook lists them, with its name:
 * [{ name, rows }]. Rows keep their position (empty rows stay as []), so row numbers match Excel.
 */
export async function readXlsxSheets(buffer, { maxRows = 5000, maxCols = 60, maxSheets = 30 } = {}) {
  const zip = await loadZip(buffer);
  const strings = await sharedStrings(zip);
  const wb = (await zip.file('xl/workbook.xml')?.async('string')) ?? '';
  const rels = (await zip.file('xl/_rels/workbook.xml.rels')?.async('string')) ?? '';
  const target = {};
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /\bId="([^"]+)"/.exec(m[0])?.[1];
    const t = /\bTarget="([^"]+)"/.exec(m[0])?.[1];
    if (id && t) target[id] = t.replace(/^\/?(xl\/)?/, 'xl/');
  }
  const listed = [...wb.matchAll(/<sheet\b[^>]*>/g)].map((m) => ({
    name: decode(/\bname="([^"]*)"/.exec(m[0])?.[1] ?? ''),
    file: target[/\br:id="([^"]+)"/.exec(m[0])?.[1]],
  })).filter((x) => x.file && zip.file(x.file));
  const sheets = listed.length ? listed : sheetFilesOf(zip).map((f, i) => ({ name: `Sheet${i + 1}`, file: f }));
  if (!sheets.length) throw new Error('No worksheet found in this Excel file.');
  const out = [];
  for (const sh of sheets.slice(0, maxSheets)) {
    out.push({ name: sh.name, rows: parseSheet(await zip.file(sh.file).async('string'), strings, { maxRows, maxCols }) });
  }
  return out;
}

/** Convert an Excel serial date (1900 system) to "YYYY-MM-DD" and "HH:MM". */
export function excelSerialToDate(n) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 1 || n > 2958465) return null;
  const ms = Math.round((n - 25569) * 86400000); // 25569 = days from 1899-12-30 to 1970-01-01
  const d = new Date(ms);
  const date = d.toISOString().slice(0, 10);
  const frac = n % 1;
  const time = frac > 0 ? d.toISOString().slice(11, 16) : null;
  return { date, time };
}

export function writeXlsx({ sheetName = 'Tasks', header, rows, widths = [] }) {
  return writeXlsxBook({ title: sheetName, sheets: [{ name: sheetName, header, rows, widths }] });
}

const SHEET_NAME_BAD = new Set(['[', ']', '*', '?', ':', '/', '\\']);
const cleanSheetName = (n) => [...String(n)].map((c) => (SHEET_NAME_BAD.has(c) ? ' ' : c)).join('').slice(0, 31) || 'Sheet';

/** A workbook with several sheets: [{ name, header, rows, widths }]. Same styling as writeXlsx. */
export async function writeXlsxBook({ title, sheets }) {
  const zip = new JSZip();
  const cell = (v, r, c, style) => {
    const ref = `${colName(c)}${r}`;
    const s = style ? ` s="${style}"` : '';
    if (v === null || v === undefined || v === '') return `<c r="${ref}"${s}/>`;
    if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"${s}><v>${v}</v></c>`;
    // Inline strings are never evaluated as formulas, so text like "=1+1" stays text.
    return `<c r="${ref}" t="inlineStr"${s}><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
  };
  const used = new Set();
  const names = sheets.map((sh) => {
    let n = cleanSheetName(sh.name);
    for (let k = 2; used.has(n.toLowerCase()); k += 1) n = `${cleanSheetName(sh.name).slice(0, 28)} ${k}`;
    used.add(n.toLowerCase());
    return n;
  });
  const overrides = sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('');
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${overrides}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`);
  zip.file('docProps/core.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(title)}</dc:title><dc:creator>Opsly</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString()}</dcterms:created></cp:coreProperties>`);
  const lastCols = sheets.map((sh) => colName(Math.max(sh.header.length, 1) - 1));
  zip.file('xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><definedNames>${names.map((n, i) => `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${esc(n)}'!$A$1:$${lastCols[i]}$${sheets[i].rows.length + 1}</definedName>`).join('')}</definedNames></workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
  zip.file('xl/styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF2432DD"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs></styleSheet>`);
  sheets.forEach(({ header, rows, widths = [] }, i) => {
    const lastCol = lastCols[i];
    const sheetRows = [
      `<row r="1">${header.map((hd, c) => cell(hd, 1, c, 1)).join('')}</row>`,
      ...rows.map((row, r) => `<row r="${r + 2}">${row.map((v, c) => cell(v, r + 2, c, 2)).join('')}</row>`),
    ];
    const cols = header.map((_, c) => `<col min="${c + 1}" max="${c + 1}" width="${widths[c] ?? 16}" customWidth="1"/>`).join('');
    zip.file(`xl/worksheets/sheet${i + 1}.xml`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetViews><sheetView workbookViewId="0"${i === 0 ? ' tabSelected="1"' : ''}><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${cols}</cols><sheetData>${sheetRows.join('')}</sheetData><autoFilter ref="A1:${lastCol}${rows.length + 1}"/></worksheet>`);
  });
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
