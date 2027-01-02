// Scenario group: the Opsly feature release. Calendar views, board grouping, template gallery,
// import / export, bulk actions, custom dropdown lists, richer task fields, notifications.
// Every feature has a positive and a negative (reverse) scenario.
import { test, expect } from '@playwright/test';
import { AUTH, apiFor, uid, drawer, gotoView, row, createTaskApi, localDate, isMobile, createUser } from './helpers.js';

test.use({ storageState: AUTH.admin });

const csv = (rows) => rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');

test.describe('Calendar', () => {
  test('week and agenda views show tasks; the choice is remembered', async ({ page }) => {
    const api = await apiFor(page);
    const t = `Week view ${uid()}`;
    await createTaskApi(api, { title: t, due_date: localDate(0), due_time: '09:30' });
    await gotoView(page, '/calendar');
    await page.getByRole('button', { name: 'Week', exact: true }).click();
    await expect(page.getByTestId('week')).toContainText(t);
    await expect(page.getByTestId('week')).toContainText('9:30');
    await page.getByRole('button', { name: 'Agenda', exact: true }).click();
    await expect(page.getByTestId('agenda')).toContainText(t);
    await page.reload();
    await expect(page.getByTestId('agenda')).toBeVisible();
    await page.getByRole('button', { name: 'Month', exact: true }).click(); // leave the default for other tests
    await expect(page.getByTestId('calendar')).toBeVisible();
  });

  test('drag a task to another day reschedules it (laptop)', async ({ page }) => {
    test.skip(isMobile(page), 'mouse drag on laptops');
    const api = await apiFor(page);
    const t = `Cal drag ${uid()}`;
    const task = await createTaskApi(api, { title: t, due_date: localDate(0), due_time: '00:01' }); // first card of the day
    // Week view shows every task of the day (month view folds busy days into "+N more").
    const target = new Date().getDay() === 1 ? localDate(1) : localDate(-1); // another day in this week
    await gotoView(page, '/calendar');
    await page.getByRole('button', { name: 'Week', exact: true }).click();
    await page.locator(`.week-card[data-task-id="${task.id}"]`).dragTo(page.locator(`.week-day[data-date="${target}"]`), { targetPosition: { x: 30, y: 20 } });
    await expect.poll(async () => (await api.get(`/tasks/${task.id}`)).body.task.due_date).toBe(target);
    await expect(page.locator('.toast').filter({ hasText: 'moved to' })).toBeVisible();
    await page.getByRole('button', { name: 'Month', exact: true }).click();
  });

  test('minimal month: each task is a line with a priority dot; the time is in its tooltip; the year is quiet', async ({ page }) => {
    const api = await apiFor(page);
    const t = `Minimal ${uid()}`;
    const task = await createTaskApi(api, { title: t, due_date: localDate(0), due_time: '00:02', priority: 'urgent' });
    await gotoView(page, '/calendar');
    await page.getByRole('button', { name: 'Month', exact: true }).click();
    await expect(page.locator('.cal-title .cal-year')).toHaveText(String(new Date().getFullYear()));
    const chip = page.locator(`.cal-chip[data-task-id="${task.id}"]`);
    if (!isMobile(page)) {
      await expect(chip).toBeVisible();
      await expect(chip.locator('.cal-dot')).toBeAttached();
      await expect(chip).toHaveClass(/urgent/);
    }
    await expect(chip).toHaveAttribute('title', /12:02|00:02/);
  });

  test('NEGATIVE: month cells show no times, count badges or busy-day shading', async ({ page }) => {
    const api = await apiFor(page);
    const task = await createTaskApi(api, { title: `Quiet ${uid()}`, due_date: localDate(0), due_time: '00:03' });
    await gotoView(page, '/calendar');
    await page.getByRole('button', { name: 'Month', exact: true }).click();
    await expect(page.locator(`.cal-day[data-date="${localDate(0)}"]`)).toBeVisible();
    await expect(page.locator(`.cal-chip[data-task-id="${task.id}"] b`)).toHaveCount(0);
    await expect(page.locator('.cal-count')).toHaveCount(0);
    await expect(page.locator('.cal-day[class*="heat-"]')).toHaveCount(0);
  });

  test('NEGATIVE: tasks without a due date are listed in the "No due date" tray, not on a day', async ({ page }) => {
    const api = await apiFor(page);
    const t = `Undated ${uid()}`;
    const task = await createTaskApi(api, { title: t, priority: 'urgent' });
    await gotoView(page, '/calendar');
    await expect(page.getByTestId('cal-tray')).toContainText(t);
    await expect(page.locator(`.cal-chip[data-task-id="${task.id}"]`)).toHaveCount(0);
  });
});

test.describe('Board', () => {
  test('no explainer box; grouping by priority moves a card by changing priority', async ({ page }) => {
    const api = await apiFor(page);
    const t = `Group ${uid()}`;
    const task = await createTaskApi(api, { title: t, priority: 'low', due_date: '2000-01-02' });
    await gotoView(page, '/board');
    await expect(page.getByTestId('board-explainer')).toHaveCount(0);
    await page.getByTestId('board-group').selectOption('priority');
    const card = page.locator(`[data-testid="board-card"][data-task-id="${task.id}"]`);
    await expect(page.locator('section[data-value="low"]').locator(`[data-task-id="${task.id}"]`)).toBeVisible();
    if (isMobile(page)) {
      await api.patch(`/tasks/${task.id}`, { version: task.version, priority: 'high' });
      await page.reload();
    } else {
      await card.dragTo(page.locator('section[data-value="high"]'), { targetPosition: { x: 40, y: 16 } });
    }
    await expect(page.locator('section[data-value="high"]').locator(`[data-task-id="${task.id}"]`)).toBeVisible();
    await expect.poll(async () => (await api.get(`/tasks/${task.id}`)).body.task.priority).toBe('high');
    await page.getByTestId('board-group').selectOption('status'); // reset for other tests
  });

  test('NEGATIVE: filtering the board to a word that matches nothing leaves every column empty', async ({ page }) => {
    await gotoView(page, '/board');
    await page.getByRole('searchbox', { name: 'Filter cards' }).fill(`nothing-${uid()}`);
    await expect(page.getByTestId('board-card')).toHaveCount(0);
  });
});

test.describe('Template gallery', () => {
  test('search, preview with edited checklist, then create', async ({ page }) => {
    const name = `Hire ${uid()}`;
    await gotoView(page, '/templates');
    await page.getByTestId('template-search').fill('payroll');
    await expect(page.getByTestId('template-payroll')).toBeVisible();
    await expect(page.getByTestId('template-onboarding')).toHaveCount(0);
    await page.getByTestId('template-search').fill('');
    await page.getByTestId('template-onboarding').getByRole('button', { name: 'Use template' }).click();
    const dlg = page.locator('[data-modal="template"]');
    await dlg.getByLabel('Employee name').fill(name);
    await dlg.getByRole('checkbox', { name: 'Include this step' }).first().uncheck();
    await dlg.getByRole('textbox', { name: 'New checklist step' }).fill('Order business cards');
    await dlg.getByRole('textbox', { name: 'New checklist step' }).press('Enter');
    await dlg.getByTestId('tpl-create').click();
    await expect(drawer(page).getByLabel('Task title')).toHaveValue(`Onboard: ${name}`);
    await expect(drawer(page).getByText('0/9 done')).toBeVisible(); // 9 - 1 unticked + 1 added
    await expect(drawer(page)).toContainText('Order business cards');
  });

  test('custom template: save, use, delete', async ({ page }) => {
    const name = `Vendor setup ${uid()}`;
    await gotoView(page, '/templates');
    await page.getByTestId('template-new').click();
    const dlg = page.locator('[data-modal="new template"]');
    await dlg.getByLabel('Template name').fill(name);
    await dlg.getByLabel('Due in days').fill('3');
    for (const s of ['Collect tax form', 'Add to accounting']) {
      await dlg.getByRole('textbox', { name: 'New checklist step' }).fill(s);
      await dlg.getByRole('textbox', { name: 'New checklist step' }).press('Enter');
    }
    await dlg.getByTestId('tpl-save').click();
    const card = page.locator('.tpl-card').filter({ hasText: name });
    await expect(card).toBeVisible();
    await expect(card).toContainText('2 steps');
    await card.getByRole('button', { name: `Delete template ${name}` }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await expect(card).toHaveCount(0);
  });

  test('NEGATIVE: a custom template needs a name, and built-in templates cannot be deleted', async ({ page }) => {
    await gotoView(page, '/templates');
    await page.getByTestId('template-new').click();
    const dlg = page.locator('[data-modal="new template"]');
    await dlg.getByTestId('tpl-save').click();
    await expect(dlg.getByText('Give the template a name.')).toBeVisible();
    const api = await apiFor(page);
    expect((await api.del('/templates/onboarding')).status).toBe(404);
    expect((await api.post('/templates', { name: 'x', dueInDays: 999 })).status).toBe(400);
  });
});

test.describe('Import', () => {
  test('CSV with odd headers: map, preview, import, then undo', async ({ page }) => {
    const id = uid();
    const file = csv([
      ['Task name', 'Deadline', 'Importance', 'Owner', 'Tags', 'Steps', 'Notes'],
      [`Import A ${id}`, '15/01/2027', 'urgent', 'admin@asmin.test', 'vendors, contracts', '[x] Quote; [ ] Sign', 'From the old sheet'],
      [`Import B ${id}`, 'tomorrow', 'low', '', '', '', ''],
      ['', '2027-01-01', 'high', '', '', '', 'no title here'],
    ]);
    await gotoView(page, '/import');
    await page.getByTestId('import-file').setInputFiles({ name: `old-${id}.csv`, mimeType: 'text/csv', buffer: Buffer.from(file) });
    await expect(page.getByTestId('map-0')).toHaveValue('title');
    await expect(page.getByTestId('map-1')).toHaveValue('due_date');
    await page.getByTestId('import-preview').click();
    await expect(page.getByTestId('import-summary')).toContainText('2 ready');
    await expect(page.getByTestId('import-summary')).toContainText('1 with problems');
    await page.getByTestId('import-commit').click();
    await expect(page.getByTestId('import-result')).toContainText('2 tasks imported');
    const api = await apiFor(page);
    const list = (await api.get(`/tasks?q=Import A ${id}`)).body;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ due_date: '2027-01-15', priority: 'urgent', labels: ['vendors', 'contracts'] });
    expect(list[0].checklist.map((c) => c.done)).toEqual([true, false]);
    await page.getByTestId('import-undo').click();
    await expect.poll(async () => (await api.get(`/tasks?q=${id}`)).body.length).toBe(0);
  });

  test('plain text file: one task per line with quick-add words', async ({ page }) => {
    const id = uid();
    await gotoView(page, '/import');
    await page.getByTestId('import-file').setInputFiles({ name: 'list.txt', mimeType: 'text/plain', buffer: Buffer.from(`- Call landlord ${id} tomorrow !high\n- Buy chairs ${id} #office\n`) });
    await page.getByTestId('import-preview').click();
    await expect(page.getByTestId('import-summary')).toContainText('2 ready');
    await page.getByTestId('import-commit').click();
    await expect(page.getByTestId('import-result')).toContainText('2 tasks imported');
    const api = await apiFor(page);
    const t = (await api.get(`/tasks?q=Call landlord ${id}`)).body[0];
    expect(t).toMatchObject({ priority: 'high', due_date: localDate(1) });
  });

  test('NEGATIVE: unsupported or broken files are refused with a clear message and nothing is created', async ({ page }) => {
    await gotoView(page, '/import');
    await page.getByTestId('import-file').setInputFiles({ name: 'old.xls', mimeType: 'application/vnd.ms-excel', buffer: Buffer.from('not really excel') });
    await expect(page.locator('.import-card .field-error')).toContainText(/\.xlsx|Save it as/i);
    await page.getByTestId('import-file').setInputFiles({ name: 'broken.xlsx', mimeType: 'application/octet-stream', buffer: Buffer.from('PK broken zip') });
    await expect(page.locator('.import-card .field-error')).toBeVisible();
    const api = await apiFor(page);
    const r = await api.post('/import/commit', { token: 'nope', mapping: {} });
    expect(r.status).toBe(410);
  });

  test('NEGATIVE: without a title column the preview is blocked', async ({ page }) => {
    await gotoView(page, '/import');
    await page.getByTestId('import-file').setInputFiles({ name: 'cols.csv', mimeType: 'text/csv', buffer: Buffer.from(csv([['Foo', 'Bar'], ['a', 'b']])) });
    await page.getByTestId('map-0').selectOption('');
    await page.getByTestId('map-1').selectOption('');
    await page.getByTestId('import-preview').click();
    await expect(page.getByText('Choose which column holds the task title.')).toBeVisible();
  });
});

test.describe('Export', () => {
  test('every format downloads and the files are real', async ({ page }) => {
    const api = await apiFor(page);
    await createTaskApi(api, { title: `Export me ${uid()}`, due_date: localDate(2), checklist: [{ text: 'a' }] });
    const magic = { xlsx: 'PK', docx: 'PK', pdf: '%PDF', ics: 'BEGIN:VCALENDAR', json: '{' };
    for (const format of ['csv', 'xlsx', 'pdf', 'docx', 'json', 'ics', 'md', 'txt']) {
      const res = await page.request.get(`/api/export?format=${format}`);
      expect(res.status(), format).toBe(200);
      expect(res.headers()['content-disposition']).toContain(`opsly-tasks-`);
      const body = (await res.body()).toString('latin1').replace(/^\ufeff|^ï»¿/, '');
      if (magic[format]) expect(body.startsWith(magic[format]), format).toBeTruthy();
      if (format === 'csv') expect(body.split('\n')[0]).toContain('Title');
    }
  });

  test('export page links use the chosen scope; Excel download works from the UI', async ({ page }) => {
    await gotoView(page, '/import');
    await page.getByTestId('export-scope').selectOption('open=1');
    await expect(page.getByTestId('export-xlsx')).toHaveAttribute('href', /format=xlsx&open=1/);
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-xlsx').click()]);
    expect(dl.suggestedFilename()).toMatch(/\.xlsx$/);
  });

  test('NEGATIVE: unknown format is rejected and signed-out users cannot export', async ({ page, browser }) => {
    expect((await page.request.get('/api/export?format=exe')).status()).toBe(400);
    const anon = await browser.newContext({ storageState: { cookies: [], origins: [] }, baseURL: test.info().project.use.baseURL });
    expect((await anon.request.get('/api/export?format=csv')).status()).toBe(401);
    await anon.close();
  });
});

test.describe('Bulk actions', () => {
  test('select tasks and change priority, then undo', async ({ page }) => {
    const api = await apiFor(page);
    const id = uid();
    await createTaskApi(api, { title: `Bulk ${id} one`, priority: 'low' });
    await createTaskApi(api, { title: `Bulk ${id} two`, priority: 'low' });
    await gotoView(page, '/tasks');
    await page.getByRole('searchbox', { name: 'Search tasks' }).fill(`Bulk ${id}`);
    await expect(row(page, `Bulk ${id}`)).toHaveCount(2);
    await page.getByTestId('select-all').check();
    await expect(page.getByTestId('bulk-bar')).toContainText('2 selected');
    await page.getByTestId('bulk-bar').getByRole('button', { name: 'Change…' }).click();
    await page.getByRole('menuitem', { name: 'Priority' }).click();
    await page.getByRole('dialog').getByLabel('New value').selectOption('urgent');
    await page.getByTestId('bulk-apply').click();
    await expect.poll(async () => (await api.get(`/tasks?q=Bulk ${id}&priority=urgent`)).body.length).toBe(2);
    await page.locator('.toast').filter({ hasText: 'Change priority' }).getByRole('button', { name: 'Undo' }).click();
    await expect.poll(async () => (await api.get(`/tasks?q=Bulk ${id}&priority=low`)).body.length).toBe(2);
    await page.getByRole('searchbox', { name: 'Search tasks' }).fill('');
  });

  test('NEGATIVE: a task changed by someone else is skipped, not overwritten', async ({ page }) => {
    const api = await apiFor(page);
    const a = await createTaskApi(api, { title: `Stale ${uid()}` });
    const b = await createTaskApi(api, { title: `Fresh ${uid()}` });
    await api.patch(`/tasks/${a.id}`, { version: a.version, title: `${a.title} edited` }); // a is now version 2
    const r = await api.post('/tasks/bulk', { items: [{ id: a.id, version: a.version }, { id: b.id, version: b.version }], action: 'update', field: 'priority', value: 'high' });
    expect(r.status).toBe(200);
    expect(r.body.done.map((d) => d.id)).toEqual([b.id]);
    expect(r.body.skipped[0]).toMatchObject({ id: a.id });
    expect((await api.get(`/tasks/${a.id}`)).body.task.priority).toBe('medium');
    expect((await api.post('/tasks/bulk', { items: [{ id: b.id, version: 2 }], action: 'update', field: 'title', value: 'x' })).status).toBe(400);
  });
});

test.describe('Richer task form and custom lists', () => {
  test('new fields save: start date, repeat weekdays, reminder, department (custom), estimate', async ({ page }) => {
    const id = uid();
    const dept = `Ops ${id}`;
    const api = await apiFor(page);
    expect((await api.post('/options', { kind: 'department', label: dept })).status).toBe(201);
    await page.reload();
    await gotoView(page, '/tasks');
    await page.goto('/#/tasks?task=new');
    const d = drawer(page);
    await d.getByLabel('Task title').fill(`Full form ${id}`);
    await d.getByRole('button', { name: 'Tomorrow' }).click();
    await d.getByLabel('Start date').fill(localDate(0));
    await d.getByLabel('Repeat').selectOption('weekdays');
    await d.getByLabel('Reminder').selectOption('1h');
    await d.getByLabel('Department').selectOption(dept);
    await d.getByLabel('Estimate').selectOption('90');
    await d.getByRole('button', { name: 'Create task' }).click();
    await expect.poll(async () => (await api.get(`/tasks?q=Full form ${id}`)).body.length).toBe(1);
    const t = (await api.get(`/tasks?q=Full form ${id}`)).body[0];
    expect(t).toMatchObject({ due_date: localDate(1), due_time: null, start_date: localDate(0), recurrence: 'weekdays', reminder: '1h', department: dept, estimate_minutes: 90 });
  });

  test('Schedule starts with Due date and Start date side by side; no "null" text in the form', async ({ page }) => {
    const api = await apiFor(page);
    const t = await createTaskApi(api, { title: `Order ${uid()}`, due_date: localDate(2) });
    await page.goto(`/#/tasks?task=${t.id}`);
    const d = drawer(page);
    const date = d.getByTestId('due-date-field');
    const start = d.getByLabel('Start date');
    await expect(date).toContainText('Due date');
    const [bd, bs] = [await date.boundingBox(), await start.boundingBox()];
    if (isMobile(page)) expect(bs.y).toBeGreaterThan(bd.y);
    else { expect(bs.x).toBeGreaterThan(bd.x); expect(Math.abs(bs.y - (bd.y + bd.height - bs.height))).toBeLessThan(6); }
    // Typing a date keeps the cursor in the field (the section is no longer rebuilt).
    await d.getByLabel('Due date').fill(localDate(3));
    await expect(d.getByLabel('Due date')).toBeFocused();
    await expect(d).not.toContainText(/\bnull\b/);
  });

  test('NEGATIVE: there is no Due time field; a time saved earlier is kept; no due date locks the reminder', async ({ page }) => {
    const api = await apiFor(page);
    const t = await createTaskApi(api, { title: `NoTime ${uid()}`, due_date: localDate(1), due_time: '09:00' });
    await page.goto(`/#/tasks?task=${t.id}`);
    const d = drawer(page);
    await expect(d.getByLabel('Due date')).toHaveValue(localDate(1));
    await expect(d.getByLabel('Due time')).toHaveCount(0);
    await expect(d.locator('input[type="time"]')).toHaveCount(0);
    await d.getByLabel('Priority').selectOption('high');
    await d.getByRole('button', { name: 'Save' }).click();
    await expect.poll(async () => (await api.get(`/tasks/${t.id}`)).body.task.priority).toBe('high');
    expect((await api.get(`/tasks/${t.id}`)).body.task.due_time).toBe('09:00');
    await d.getByRole('button', { name: 'Clear', exact: true }).click();
    await expect(d.getByLabel('Reminder')).toBeDisabled();
    await expect(d.getByRole('button', { name: 'Clear', exact: true })).toBeHidden();
    await expect(d).not.toContainText(/\bnull\b/);
  });

  test('NEGATIVE: date and dependency rules are enforced by the server', async ({ page }) => {
    const api = await apiFor(page);
    expect((await api.post('/tasks', { title: 'bad', start_date: '2027-02-02', due_date: '2027-02-01' })).status).toBe(400);
    expect((await api.post('/tasks', { title: 'bad', due_time: '10:00' })).status).toBe(400);
    expect((await api.post('/tasks', { title: 'bad', due_date: '2027-02-01', due_time: '25:00' })).status).toBe(400);
    expect((await api.post('/tasks', { title: 'bad', category: 'not-a-category' })).status).toBe(400);
    const a = await createTaskApi(api, { title: `Blocker ${uid()}` });
    const b = await createTaskApi(api, { title: `Blocked ${uid()}`, blocked_by: a.id });
    expect((await api.patch(`/tasks/${b.id}`, { version: b.version, status: 'done' })).status).toBe(400);
    expect((await api.patch(`/tasks/${a.id}`, { version: a.version, blocked_by: b.id })).status).toBe(400); // cycle
    expect((await api.patch(`/tasks/${b.id}`, { version: b.version, blocked_by: b.id })).status).toBe(400); // self
  });

  test('NEGATIVE: members can add list items but cannot rename or hide them', async ({ page, browser }) => {
    const admin = await apiFor(page);
    const member = await createUser(admin, { role: 'member' });
    const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL, storageState: { cookies: [], origins: [] } });
    const login = await ctx.request.post('/api/auth/login', { data: { email: member.email, password: member.password } });
    expect(login.ok()).toBeTruthy();
    const { csrf } = await (await ctx.request.get('/api/auth/me')).json();
    const H = { 'X-CSRF-Token': csrf };
    const add = await ctx.request.post('/api/options', { headers: H, data: { kind: 'location', label: `Room ${uid()}` } });
    expect(add.status()).toBe(201);
    const { id } = (await add.json());
    const opts = (await (await ctx.request.get('/api/options')).json()).location;
    const mine = opts.find((o) => o.id === id) ?? opts[opts.length - 1];
    expect((await ctx.request.patch(`/api/options/${mine.id}`, { headers: H, data: { archived: true } })).status()).toBe(403);
    expect((await ctx.request.post('/api/options', { headers: H, data: { kind: 'colour', label: 'x' } })).status()).toBe(400);
    await ctx.close();
  });

  test('duplicate copies the task with a fresh history', async ({ page }) => {
    const api = await apiFor(page);
    const t = await createTaskApi(api, { title: `Dup ${uid()}`, priority: 'high', checklist: [{ text: 'one', done: true }] });
    const r = await api.post(`/tasks/${t.id}/duplicate`);
    expect(r.status).toBe(201);
    expect(r.body.id).not.toBe(t.id);
    expect(r.body.priority).toBe('high');
    expect(r.body.checklist[0].done).toBe(false);
    expect((await api.post('/tasks/999999/duplicate')).status).toBe(404);
  });
});

test.describe('Notifications', () => {
  test('assigning a task notifies the assignee; the bell shows unread items', async ({ page, browser }) => {
    const admin = await apiFor(page);
    const member = await createUser(admin, { role: 'member' });
    const t = await createTaskApi(admin, { title: `Notify ${uid()}`, assignee_id: member.id, due_date: localDate(0) });
    const ctx = await browser.newContext({ ...test.info().project.use, storageState: { cookies: [], origins: [] } });
    const p = await ctx.newPage();
    await p.goto('/');
    await p.getByLabel('Email').fill(member.email);
    await p.getByLabel('Password', { exact: true }).fill(member.password);
    await p.getByRole('button', { name: 'Sign in' }).click();
    await expect(p.locator('.bell-badge')).toBeVisible();
    await p.getByTestId('bell').click();
    await expect(p.getByTestId('notif-panel')).toContainText(t.title);
    await ctx.close();
  });

  test('NEGATIVE: nobody is notified about their own actions', async ({ page }) => {
    const api = await apiFor(page);
    const me = (await api.get('/auth/me')).body.user;
    const before = (await api.get('/notifications')).body.items.length;
    await createTaskApi(api, { title: `Self ${uid()}`, assignee_id: me.id });
    expect((await api.get('/notifications')).body.items.length).toBe(before);
  });
});

test.describe('No stray "null" text', () => {
  test.use({ storageState: AUTH.admin });
  test('main pages and the task form never show the word "null"', async ({ page }) => {
    test.slow();
    for (const v of ['/home', '/tasks', '/board', '/calendar', '/templates', '/expenses', '/reports', '/settings', '/users', '/trash', '/audit', '/import']) {
      await gotoView(page, v);
      await page.waitForTimeout(300);
      await expect(page.locator('main'), v).not.toContainText(/\bnull\b/);
    }
    await page.goto('/#/tasks?task=new');
    await expect(drawer(page)).not.toContainText(/\bnull\b/);
  });

  test('NEGATIVE: the guard still catches it: a raw append(null) prints nothing now', async ({ page }) => {
    await gotoView(page, '/home');
    const text = await page.evaluate(() => { const d = document.createElement('div'); d.append('a', null, undefined, false, 'b'); d.replaceChildren(...d.childNodes, null); return d.textContent; });
    expect(text).toBe('ab');
  });
});
