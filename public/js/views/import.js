// Import & export. Import: choose a file → match columns → preview every row → import (all or nothing) → Undo.
// Export: download every task (or a filtered set) in eight common formats.
import { h, icon, catLabel, STATUS_LABEL, PRIORITY_LABEL } from '../dom.js';
import { get, post } from '../api.js';
import { state, emit } from '../state.js';
import { toast, toastError, field } from '../ui.js';

const ACCEPT = '.csv,.tsv,.txt,.md,.xlsx,.xlsm,.json,.ics,.docx,.pdf';
const MAX_BYTES = 10 * 1024 * 1024;
export const EXPORTS = [
  { format: 'xlsx', name: 'Excel', ext: '.xlsx', desc: 'Spreadsheet with filters. Opens in Excel, Google Sheets, Numbers.', icon: 'table' },
  { format: 'csv', name: 'CSV', ext: '.csv', desc: 'Plain table for any tool or another task app.', icon: 'file' },
  { format: 'pdf', name: 'PDF', ext: '.pdf', desc: 'Printable report. Can be imported back exactly.', icon: 'file' },
  { format: 'docx', name: 'Word', ext: '.docx', desc: 'Document with a table and full task details.', icon: 'file' },
  { format: 'ics', name: 'Calendar', ext: '.ics', desc: 'Due dates for Google Calendar, Outlook, Apple Calendar.', icon: 'calendar' },
  { format: 'json', name: 'JSON', ext: '.json', desc: 'Complete data for developers and backups.', icon: 'code' },
  { format: 'md', name: 'Markdown', ext: '.md', desc: 'Readable list for Notion, GitHub, Obsidian.', icon: 'list' },
  { format: 'txt', name: 'Text', ext: '.txt', desc: 'One task per line. Easy to paste anywhere.', icon: 'file' },
];

const fileToBase64 = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
  r.onerror = () => reject(new Error('The file could not be read.'));
  r.readAsDataURL(file);
});

export default {
  title: 'Import & export',
  async render(el) {
    el.append(h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Import & export'),
      h('div', { class: 'muted small' }, 'Bring tasks in from Excel, CSV, PDF, Word, text, JSON or calendar files, and download them in any of these formats.'))));
    const importCard = h('section', { class: 'card card-pad import-card', 'aria-labelledby': 'imp-h' });
    el.append(importCard, exportSection());
    startImport(importCard);
  },
};

function exportSection() {
  const scope = h('select', { class: 'select', 'aria-label': 'What to export', 'data-testid': 'export-scope' },
    h('option', { value: '' }, 'All tasks'), h('option', { value: 'open=1' }, 'Open tasks only'),
    h('option', { value: 'assignee=me' }, 'Assigned to me'), h('option', { value: 'due=overdue' }, 'Overdue'),
    h('option', { value: 'status=done' }, 'Completed'), h('option', { value: 'deleted=1' }, 'Trash'));
  const grid = h('div', { class: 'export-grid' });
  const draw = () => grid.replaceChildren(...EXPORTS.map((x) => h('a', {
    class: 'export-tile', href: `/api/export?format=${x.format}${scope.value ? `&${scope.value}` : ''}`, download: '', 'data-testid': `export-${x.format}`,
  }, h('span', { class: 'avatar' }, icon(x.icon)), h('span', {}, h('b', {}, `${x.name} `), h('span', { class: 'muted small' }, x.ext)), h('span', { class: 'muted small' }, x.desc))));
  scope.addEventListener('change', draw);
  draw();
  return h('section', { class: 'card card-pad', 'aria-labelledby': 'exp-h' },
    h('div', { class: 'section-title' }, h('h2', { id: 'exp-h' }, icon('download'), 'Export'), scope),
    h('p', { class: 'muted small' }, 'Tip: on the Tasks page, "Export" downloads exactly the tasks you have filtered.'),
    grid);
}

function startImport(card) {
  const fileInput = h('input', { type: 'file', accept: ACCEPT, class: 'sr-only', id: 'imp-file', 'data-testid': 'import-file' });
  const status = h('p', { class: 'muted small', role: 'status', 'aria-live': 'polite' });
  const drop = h('label', { class: 'dropzone', for: 'imp-file', 'data-testid': 'dropzone' },
    icon('upload'), h('b', {}, 'Choose a file or drop it here'),
    h('span', { class: 'muted small' }, 'Excel (.xlsx), CSV, TSV, PDF, Word (.docx), TXT, Markdown, JSON, calendar (.ics). Up to 10 MB, 2,000 rows.'));
  card.replaceChildren(
    h('div', { class: 'section-title' }, h('h2', { id: 'imp-h' }, icon('upload'), 'Import tasks'),
      h('div', { class: 'row-gap' },
        h('a', { class: 'btn btn-outline btn-sm', href: '/api/import/sample.xlsx', download: '' }, icon('download'), 'Excel template'),
        h('a', { class: 'btn btn-outline btn-sm', href: '/api/import/sample.csv', download: '' }, icon('download'), 'CSV template'))),
    h('ol', { class: 'steps' }, h('li', { class: 'on' }, 'Choose file'), h('li', {}, 'Match columns'), h('li', {}, 'Check & import')),
    drop, fileInput, status,
    h('details', { class: 'muted small help-more' }, h('summary', {}, 'Which columns and words are understood?'),
      h('p', {}, 'Any column order works. Headers like Task, Name, Subject → title; Deadline, Due → due date; Owner, Assigned to, Email → assignee; Tags → labels; Steps, Subtasks → checklist. Dates like 2026-01-15, 15/01/2026, Jan 15 2026 or 15 Jan are read. Words like "urgent", "in progress", "every month", "2h", "1 day before" are understood.'),
      h('p', {}, 'Text files: one task per line, e.g. "Pay rent tomorrow at 3pm !high #finance @Sara", or blocks of "Title: … / Due: … / Priority: …".')));

  const pick = async (file) => {
    if (!file) return;
    if (file.size > MAX_BYTES) { status.textContent = `${file.name} is larger than 10 MB. Split it into smaller files.`; status.className = 'field-error'; return; }
    status.className = 'muted small';
    status.textContent = `Reading ${file.name}…`;
    drop.classList.add('busy');
    try {
      const parsed = await post('/import/parse', { filename: file.name, data: await fileToBase64(file) });
      if (!parsed.rowCount) throw new Error('No tasks were found in this file.');
      mapStep(card, parsed);
    } catch (err) {
      drop.classList.remove('busy');
      status.className = 'field-error';
      status.textContent = err.message;
      fileInput.value = '';
    }
  };
  fileInput.addEventListener('change', () => pick(fileInput.files[0]));
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('drop-target'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('drop-target'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('drop-target'); pick(e.dataTransfer.files[0]); });
}

function selectOf(name, label, entries, selected) {
  return h('select', { class: 'select', name, 'aria-label': label }, entries.map(([v, l]) => h('option', { value: v, selected: String(v) === String(selected) }, l)));
}

function mapStep(card, parsed) {
  const mapping = { ...(parsed.mapping ?? {}) };
  const isTable = parsed.kind === 'table';
  const fieldEntries = [['', '— Skip this column —'], ...Object.entries(parsed.fields)];
  const mapRows = isTable ? parsed.columns.map((col, i) => {
    const sel = selectOf(`map-${i}`, `Field for column ${col}`, fieldEntries, mapping[i] ?? '');
    sel.dataset.testid = `map-${i}`;
    sel.addEventListener('change', () => {
      if (sel.value) for (const [k, v] of Object.entries(mapping)) if (v === sel.value && Number(k) !== i) { delete mapping[k]; card.querySelector(`[name="map-${k}"]`).value = ''; }
      if (sel.value) mapping[i] = sel.value; else delete mapping[i];
      mapErr.textContent = '';
    });
    const samples = parsed.sample.map((r) => r[i]).filter((v) => v !== '' && v !== null && v !== undefined).slice(0, 2).join(' · ');
    return h('tr', {}, h('th', { scope: 'row' }, col || `Column ${i + 1}`), h('td', { class: 'muted small cell-clip' }, samples || '—'), h('td', {}, sel));
  }) : [];
  const mapErr = h('p', { class: 'field-error', role: 'alert' });
  const defStatus = selectOf('d-status', 'Default status', Object.entries(STATUS_LABEL), 'todo');
  const defPriority = selectOf('d-priority', 'Default priority', Object.entries(PRIORITY_LABEL), 'medium');
  const defCategory = selectOf('d-category', 'Default category', state.options.category.filter((c) => !c.archived).map((c) => [c.value, c.label]), 'general');
  const defAssignee = selectOf('d-assignee', 'Default assignee', [['', 'Unassigned'], ...state.users.filter((u) => u.active).map((u) => [u.id, u.name])], '');
  const dateFormat = selectOf('dateFormat', 'Date format', [['auto', 'Detect automatically'], ['dmy', 'Day/Month/Year (15/01/2026)'], ['mdy', 'Month/Day/Year (01/15/2026)']], 'auto');
  const body = () => ({
    token: parsed.token, mapping, dateFormat: dateFormat.value,
    defaults: { status: defStatus.value, priority: defPriority.value, category: defCategory.value, assignee_id: defAssignee.value || null },
  });
  const next = h('button', {
    class: 'btn btn-primary', type: 'button', 'data-testid': 'import-preview',
    onclick: async () => {
      if (isTable && !Object.values(mapping).includes('title')) { mapErr.textContent = 'Choose which column holds the task title.'; return; }
      next.disabled = true;
      try { previewStep(card, parsed, body, await post('/import/preview', body())); } catch (err) { next.disabled = false; if (err.status === 410) { toastError(err); startImport(card); } else mapErr.textContent = err.message; }
    },
  }, 'Preview', icon('chevronRight'));
  card.replaceChildren(
    h('div', { class: 'section-title' }, h('h2', { id: 'imp-h' }, icon('upload'), 'Import tasks'), h('span', { class: 'chip' }, icon('file'), parsed.filename)),
    h('ol', { class: 'steps' }, h('li', { class: 'done' }, 'Choose file'), h('li', { class: 'on' }, 'Match columns'), h('li', {}, 'Check & import')),
    h('p', {}, `Found ${parsed.rowCount} ${parsed.rowCount === 1 ? 'row' : 'rows'}${parsed.format ? ` (${parsed.format})` : ''}.`,
      isTable ? ' We matched the columns we recognised. Change any that are wrong.' : ' Tasks were read from the text; check them on the next step.'),
    isTable ? h('div', { class: 'table-wrap' }, h('table', { class: 'table map-table' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Column in your file'), h('th', {}, 'Example'), h('th', {}, 'Opsly field'))), h('tbody', {}, mapRows))) : null,
    mapErr,
    h('h3', {}, 'When a row leaves something empty, use'),
    h('div', { class: 'form-grid' }, field('Status', defStatus), field('Priority', defPriority), field('Category', defCategory), field('Assignee', defAssignee), field('Dates in the file are', dateFormat)),
    h('div', { class: 'form-actions' }, h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => startImport(card) }, 'Choose another file'), next));
}

function previewStep(card, parsed, body, preview) {
  const { summary, rows } = preview;
  const skipDup = h('input', { type: 'checkbox', checked: true, 'data-testid': 'skip-duplicates' });
  const countEl = h('b', {});
  const willImport = () => rows.filter((r) => !r.errors.length && !(skipDup.checked && r.duplicate)).length;
  const go = h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'import-commit' });
  const sync = () => { const n = willImport(); countEl.textContent = String(n); go.textContent = `Import ${n} ${n === 1 ? 'task' : 'tasks'}`; go.disabled = n === 0; };
  skipDup.addEventListener('change', sync);
  sync();
  const user = (id) => state.usersById[id]?.name ?? '';
  const shown = rows.slice(0, 300);
  go.addEventListener('click', async () => {
    go.disabled = true;
    try {
      const res = await post('/import/commit', { ...body(), skipDuplicates: skipDup.checked });
      emit('tasks-changed');
      doneStep(card, res);
    } catch (err) { sync(); if (err.status === 410) { toastError(err); startImport(card); } else toastError(err); }
  });
  card.replaceChildren(
    h('div', { class: 'section-title' }, h('h2', { id: 'imp-h' }, icon('upload'), 'Import tasks'), h('span', { class: 'chip' }, icon('file'), parsed.filename)),
    h('ol', { class: 'steps' }, h('li', { class: 'done' }, 'Choose file'), h('li', { class: 'done' }, 'Match columns'), h('li', { class: 'on' }, 'Check & import')),
    h('div', { class: 'import-summary', 'data-testid': 'import-summary' },
      h('span', { class: 'chip chip-brand' }, `${summary.valid} ready`),
      summary.invalid ? h('span', { class: 'chip chip-accent' }, `${summary.invalid} with problems (skipped)`) : null,
      summary.duplicates ? h('span', { class: 'chip' }, `${summary.duplicates} already exist`) : null,
      summary.warnings ? h('span', { class: 'chip' }, `${summary.warnings} with notes`) : null,
      summary.newOptions.length ? h('span', { class: 'chip' }, `New categories: ${summary.newOptions.map((o) => o.label).join(', ')}`) : null),
    summary.duplicates ? h('label', { class: 'toggle' }, skipDup, 'Skip tasks that already exist (same title and due date)') : null,
    h('div', { class: 'table-wrap preview-wrap' }, h('table', { class: 'table preview-table', 'data-testid': 'import-rows' },
      h('thead', {}, h('tr', {}, ['#', 'Title', 'Status', 'Priority', 'Category', 'Due', 'Assignee', 'Checklist', 'Notes'].map((x) => h('th', {}, x)))),
      h('tbody', {}, shown.map((r) => h('tr', { class: r.errors.length ? 'row-error' : r.duplicate ? 'row-dup' : '' },
        h('td', {}, String(r.index + 1)),
        h('td', { class: 'cell-clip' }, r.task.title || h('i', { class: 'muted' }, '(no title)')),
        h('td', {}, STATUS_LABEL[r.task.status] ?? ''), h('td', {}, PRIORITY_LABEL[r.task.priority] ?? ''),
        h('td', {}, catLabel(r.task.category ?? '')),
        h('td', {}, [r.task.due_date, r.task.due_time].filter(Boolean).join(' ')),
        h('td', {}, user(r.task.assignee_id)),
        h('td', {}, r.task.checklist?.length ? String(r.task.checklist.length) : ''),
        h('td', { class: 'small' },
          r.errors.map((e) => h('div', { class: 'field-error' }, e)),
          r.duplicate ? h('div', { class: 'muted' }, r.duplicate === 'existing' ? 'Already exists' : 'Repeated in file') : null,
          r.warnings.map((w) => h('div', { class: 'muted' }, w)))))))),
    rows.length > shown.length ? h('p', { class: 'muted small' }, `Showing the first ${shown.length} of ${rows.length} rows. All valid rows will be imported.`) : null,
    h('p', { class: 'muted small' }, 'Nothing is saved until you press Import. If any row fails, nothing is imported.'),
    h('div', { class: 'form-actions' },
      h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => mapStep(card, parsed) }, icon('chevronLeft'), 'Back'), go),
    h('span', { class: 'sr-only' }, countEl));
}

function doneStep(card, res) {
  const undo = h('button', {
    class: 'btn btn-outline', type: 'button', 'data-testid': 'import-undo',
    onclick: async () => {
      undo.disabled = true;
      try {
        // Imports can be bigger than one bulk request (500), so move them to trash in chunks.
        const deleted = [];
        for (let i = 0; i < res.ids.length; i += 500) {
          const chunk = res.ids.slice(i, i + 500);
          const tasks = await get(`/tasks?ids=${chunk.join(',')}&limit=1000`);
          if (!tasks.length) continue;
          const r = await post('/tasks/bulk', { items: tasks.map((t) => ({ id: t.id, version: t.version })), action: 'delete' });
          deleted.push(...r.done.map((d) => d.id));
        }
        emit('tasks-changed');
        toast(`Moved ${deleted.length} imported ${deleted.length === 1 ? 'task' : 'tasks'} to trash`, {
          action: { label: 'Undo', icon: 'undo', fn: async () => {
            try {
              for (let i = 0; i < deleted.length; i += 500) await post('/tasks/bulk', { items: deleted.slice(i, i + 500).map((id) => ({ id })), action: 'restore' });
              emit('tasks-changed'); toast('Import restored', { type: 'success' });
            } catch (e) { toastError(e); }
          } },
        });
        startImport(card);
      } catch (err) { undo.disabled = false; toastError(err); }
    },
  }, icon('undo'), 'Undo this import');
  toast(`Imported ${res.created} ${res.created === 1 ? 'task' : 'tasks'}`, { type: 'success' });
  card.replaceChildren(
    h('div', { class: 'section-title' }, h('h2', { id: 'imp-h' }, icon('check'), 'Import complete')),
    h('p', { 'data-testid': 'import-result' }, h('b', {}, `${res.created} ${res.created === 1 ? 'task' : 'tasks'} imported.`), res.skipped ? ` ${res.skipped} skipped (problems or duplicates).` : ''),
    h('div', { class: 'form-actions' }, undo,
      h('a', { class: 'btn btn-primary', href: `#/tasks?ids=${res.ids.slice(0, 500).join(',')}` }, 'View imported tasks'),
      h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => startImport(card) }, 'Import another file')));
}
