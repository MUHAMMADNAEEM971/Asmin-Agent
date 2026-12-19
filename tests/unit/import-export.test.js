// Unit tests: import parsing, export formats and round trips, xlsx, new repeat rules and quick-add times.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQuickAdd } from '../../public/js/quickadd.js';
import { nextDue, isValidTime } from '../../server/tasks.js';
import { parseCsv, parseDate, parseTime, parseDuration, guessMapping, linesToRecords, parseFile, normalizeRow, rowsFromParsed } from '../../server/importer.js';
import { exportTasks, FORMATS } from '../../server/exporter.js';
import { writeXlsx, readXlsx, excelSerialToDate } from '../../server/xlsx.js';

const today = new Date(2026, 11, 16); // Wednesday
const users = [{ id: 1, name: 'Ayesha Admin', email: 'ayesha@x.io', active: true }, { id: 2, name: 'Sara Khan', email: 'sara@x.io', active: true }];
const categories = [{ value: 'general', label: 'General' }, { value: 'finance', label: 'Finance' }, { value: 'hr', label: 'HR' }];
const ctx = { users, categories, dateFormat: 'auto', today, defaults: {}, headers: {} };

test('nextDue: new repeat rules clamp month ends and skip weekends', () => {
  assert.equal(nextDue('2024-02-29', 'yearly'), '2025-02-28');
  assert.equal(nextDue('2026-01-31', 'quarterly'), '2026-04-30');
  assert.equal(nextDue('2026-12-18', 'weekdays'), '2026-12-21'); // Friday -> Monday
  assert.equal(nextDue('2026-12-16', 'biweekly'), '2026-12-30');
});

test('quick add: times and new repeat words', () => {
  const q = (s) => parseQuickAdd(s, { today, users: [] });
  assert.equal(q('Call bank tomorrow at 3pm').due_time, '15:00');
  assert.equal(q('Standup at 9:30am every weekday').recurrence, 'weekdays');
  assert.equal(q('Backup every 2 weeks').recurrence, 'biweekly');
  assert.equal(q('Standup at 9:30am every weekday').due_date, '2026-12-16'); // a time or repeat with no date means today
  assert.equal(q('Pay rent').due_time, null);
});

test('time and date parsing accept common formats and reject nonsense', () => {
  assert.equal(parseTime('3pm'), '15:00');
  assert.equal(parseTime('14:30'), '14:30');
  assert.equal(parseTime('12am'), '00:00');
  assert.equal(parseTime('25:00'), null);
  assert.equal(isValidTime('24:00'), false);
  assert.equal(parseDate('2027-01-15', { today })?.date, '2027-01-15');
  assert.equal(parseDate('15/01/2027', { today })?.date, '2027-01-15'); // day > 12 means day first
  assert.equal(parseDate('01/02/2027', { today, dateFormat: 'mdy' })?.date, '2027-01-02');
  assert.equal(parseDate('01/02/2027', { today, dateFormat: 'dmy' })?.date, '2027-02-01');
  assert.equal(parseDate('Jan 15 2027', { today })?.date, '2027-01-15');
  assert.equal(parseDate('31/02/2027', { today }), null);
  assert.equal(parseDate('banana', { today }), null);
  assert.equal(parseDuration('1h 30m'), 90);
  assert.equal(parseDuration('2'), 120);
  assert.equal(parseDuration('lots'), null);
});

test('CSV: delimiter detection, quoted cells, formula prefix removed', () => {
  const p = parseCsv('Task;Due\n"Pay; rent";2027-01-01\n\'=SUM(A1);x\n');
  assert.deepEqual(p[0], ['Task', 'Due']);
  assert.equal(p[1][0], 'Pay; rent');
  assert.equal(p[2][0], '=SUM(A1)');
});

test('column mapping guesses real-world headers', () => {
  const m = guessMapping(['Task name', 'Deadline', 'Owner', 'Tags', 'Progress %', 'Dept']);
  assert.equal(m[0], 'title');
  assert.equal(m[1], 'due_date');
  assert.equal(m[2], 'assignee');
  assert.equal(m[3], 'labels');
  assert.equal(m[4], undefined); // "progress" is not status/checklist
  assert.equal(m[5], 'department');
});

test('normalizeRow: words, people, checklists; bad values become errors or warnings', () => {
  const ok = normalizeRow({ title: 'Renew lease', due_date: 'tomorrow', priority: 'URGENT', status: 'in progress', assignee: 'sara', checklist: '[x] a; [ ] b', recurrence: 'every month', reminder: '1 day before', estimate: '2h', category: 'Finance' }, ctx);
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.task.due_date, '2026-12-17');
  assert.equal(ok.task.priority, 'urgent');
  assert.equal(ok.task.status, 'in_progress');
  assert.equal(ok.task.assignee_id, 2);
  assert.deepEqual(ok.task.checklist.map((c) => c.done), [true, false]);
  assert.equal(ok.task.recurrence, 'monthly');
  assert.equal(ok.task.reminder, '1d');
  assert.equal(ok.task.estimate_minutes, 120);
  assert.equal(ok.task.category, 'finance');

  const bad = normalizeRow({ title: '', due_date: 'someday' }, ctx);
  assert.ok(bad.errors.length > 0, 'missing title is an error');
  const warn = normalizeRow({ title: 'x', assignee: 'nobody@else.io', category: 'Legal' }, ctx);
  assert.deepEqual(warn.errors, []);
  assert.equal(warn.task.assignee_id, null);
  assert.ok(warn.warnings.length > 0);
  assert.equal(warn.newOptions[0].label, 'Legal'); // new category is offered, not silently dropped
});

test('text import: quick-add lines and Key: value blocks', () => {
  const recs = linesToRecords('- [ ] Buy paper tomorrow !high\n- Fix door #office\n\nTitle: Book venue\nDue: 2027-03-01\nPriority: low\n');
  assert.equal(recs.records.length, 3, 'plain lines next to keyed blocks are kept (no data loss)');
  assert.equal(recs.records[0].line, 'Buy paper tomorrow !high');
  assert.equal(recs.records[2].title, 'Book venue');
});

test('NEGATIVE: unsupported, empty or corrupt files are refused with a message', async () => {
  await assert.rejects(parseFile('old.xls', Buffer.from('x')), /xlsx|Excel/i);
  await assert.rejects(parseFile('virus.exe', Buffer.from('x')));
  await assert.rejects(parseFile('broken.xlsx', Buffer.from('PK not a zip')));
  await assert.rejects(parseFile('broken.pdf', Buffer.from('%PDF-1.4 garbage')));
});

test('xlsx: write then read back, formulas stay text, Excel dates convert', async () => {
  const buf = await writeXlsx({ header: ['Title', 'Due'], rows: [['=1+1', '2027-01-01'], ['Ünïcode ✓', '']] });
  const back = await readXlsx(buf);
  assert.deepEqual(back[0], ['Title', 'Due']);
  assert.equal(back[1][0], '=1+1');
  assert.equal(back[2][0], 'Ünïcode ✓');
  assert.equal(excelSerialToDate(46023).date, '2026-01-01');
});

test('every export format round-trips back into the same tasks', async () => {
  const tasks = [
    { id: 1, title: 'Pay rent, "office"', description: 'Line one\nLine two', status: 'todo', priority: 'high', category: 'finance', labels: ['money'],
      checklist: [{ text: 'Get invoice', done: true }, { text: 'Transfer', done: false }], recurrence: 'monthly', reminder: '1d', start_date: null,
      due_date: '2027-01-05', due_time: '10:00', assignee_id: 2, estimate_minutes: 90, spent_minutes: 0, department: 'Admin', location: 'HQ', blocked_by: null,
      created_at: 0, updated_at: 0, created_by: 1, version: 1 },
    { id: 2, title: 'Fire drill', description: '', status: 'done', priority: 'low', category: 'general', labels: [], checklist: [], recurrence: 'none', reminder: 'none',
      start_date: null, due_date: null, due_time: null, assignee_id: null, estimate_minutes: null, spent_minutes: 0, department: '', location: '', blocked_by: null,
      created_at: 0, updated_at: 0, created_by: 1, version: 1 },
  ];
  const ectx = { users: { 1: users[0], 2: users[1] }, categoryLabel: (v) => categories.find((c) => c.value === v)?.label ?? v, title: 'Tasks', filterSummary: '' };
  for (const format of Object.keys(FORMATS)) {
    const buf = await exportTasks(format, tasks, ectx);
    assert.ok(buf.length > 20, `${format} not empty`);
    const parsed = await parseFile(`t.${FORMATS[format].ext}`, buf);
    const mapping = parsed.kind === 'table' ? guessMapping(parsed.columns) : {};
    const headers = parsed.kind === 'table' ? Object.fromEntries(Object.entries(mapping).map(([i, f]) => [f, parsed.columns[i]])) : {};
    const rows = rowsFromParsed(parsed, mapping).map((r) => normalizeRow(r, { ...ctx, headers }));
    const first = rows.find((r) => r.task.title.startsWith('Pay rent'));
    assert.ok(first, `${format}: first task found`);
    assert.deepEqual(first.errors, [], `${format}: no errors`);
    assert.equal(first.task.due_date, '2027-01-05', `${format}: due date`);
    assert.equal(first.task.priority, 'high', `${format}: priority`);
    if (!['ics'].includes(format)) assert.equal(rows.length, 2, `${format}: both tasks`);
    if (['csv', 'xlsx', 'json', 'pdf'].includes(format)) {
      assert.equal(first.task.title, 'Pay rent, "office"', `${format}: exact title`);
      assert.equal(first.task.due_time, '10:00', `${format}: time`);
      assert.deepEqual(first.task.checklist.map((c) => c.done), [true, false], `${format}: checklist`);
      assert.equal(first.task.assignee_id, 2, `${format}: assignee`);
    }
  }
});
