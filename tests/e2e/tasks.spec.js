// Scenario group: task lifecycle (create, edit, complete, delete, restore, search).
import { test, expect } from '@playwright/test';
import { AUTH, apiFor, uid, quickAdd, row, drawer, openTask, gotoView, createTaskApi, isMobile, localDate, dismissToasts } from './helpers.js';

test.use({ storageState: AUTH.admin });

test.describe('Create', () => {
  test('quick add understands date, priority, category and labels', async ({ page }) => {
    const t = `Renew domain ${uid()}`;
    await gotoView(page, '/tasks');
    await quickAdd(page, `${t} tomorrow !urgent #it #renewals`);
    const r = row(page, t);
    await expect(r).toBeVisible();
    await expect(r.locator('.prio')).toHaveText('Urgent');
    await expect(r).toContainText('Tomorrow');
    await expect(r).toContainText('IT');
    await expect(r).toContainText('#renewals');
  });

  test('full editor: create with every field, persists after reload', async ({ page }) => {
    const t = `Quarterly access review ${uid()}`;
    await gotoView(page, '/tasks');
    await page.locator('[data-view="tasks"]').getByRole('button', { name: 'New task' }).click();
    const d = drawer(page);
    await d.getByLabel('Task title').fill(t);
    await d.getByLabel('Priority').selectOption('high');
    await d.getByLabel('Category').selectOption('security');
    await d.getByRole('button', { name: 'Tomorrow' }).click();
    await d.getByRole('button', { name: 'Assign to me' }).click();
    await d.getByLabel('Labels').fill('audit');
    await d.getByLabel('Labels').press('Enter');
    await d.getByLabel('Description').fill('Check every admin account.');
    await d.getByLabel('New checklist item').fill('Export user list');
    await d.getByLabel('New checklist item').press('Enter');
    await d.getByTestId('save-task').click();
    await expect(page.locator('.toast').filter({ hasText: 'Task created' })).toBeVisible();
    await expect(d.getByRole('tab', { name: /History/ })).toBeVisible(); // reopened as saved task
    await page.reload();
    await expect(drawer(page).getByLabel('Task title')).toHaveValue(t);
    await expect(drawer(page).getByLabel('Priority')).toHaveValue('high');
    await expect(drawer(page).getByLabel('Description')).toHaveValue('Check every admin account.');
    await expect(drawer(page).getByText('Export user list')).toBeVisible();
    await expect(drawer(page).getByText('#audit')).toBeVisible();
  });

  test('NEGATIVE: empty or blank title is rejected and nothing is created', async ({ page }) => {
    await gotoView(page, '/tasks');
    await page.locator('[data-view="tasks"]').getByRole('button', { name: 'New task' }).click();
    const d = drawer(page);
    await d.getByLabel('Task title').fill('    ');
    await d.getByTestId('save-task').click();
    await expect(d.getByText('Please enter a title.')).toBeVisible();
    await expect(d).toBeVisible();
    const api = await apiFor(page);
    expect((await api.post('/tasks', { title: '   ' })).status).toBe(400);
  });

  test('NEGATIVE: quick add with only tokens and no title is refused', async ({ page }) => {
    test.skip(isMobile(page), 'desktop quick-add bar');
    await gotoView(page, '/tasks');
    const input = page.locator('.topbar').getByTestId('quickadd-input');
    await input.fill('tomorrow !high #it');
    await input.press('Enter');
    await expect(page.locator('.toast.error')).toContainText('Type what needs to be done');
  });

  test('NEGATIVE: script injection in a title is shown as plain text, never executed', async ({ page }) => {
    let dialog = false;
    page.on('dialog', (d) => { dialog = true; d.dismiss(); });
    const t = `<img src=x onerror=alert(1)> ${uid()}`;
    const api = await apiFor(page);
    await createTaskApi(api, { title: t, description: '<script>alert(2)</script>' });
    await gotoView(page, '/tasks');
    await expect(row(page, t).locator('.t-title')).toHaveText(t);
    await openTask(page, t);
    await expect(drawer(page).getByLabel('Description')).toHaveValue('<script>alert(2)</script>');
    expect(dialog).toBe(false);
    expect(await page.locator('img[src="x"]').count()).toBe(0);
  });

  test('NEGATIVE (API): invalid fields are rejected with clear messages', async ({ page }) => {
    test.skip(test.info().project.name !== 'Desktop 1440', 'API validation once is enough');
    const api = await apiFor(page);
    const cases = [
      [{ title: 'x'.repeat(201) }, 'title'],
      [{ title: 'ok', priority: 'super' }, 'priority'],
      [{ title: 'ok', status: 'deleted' }, 'status'],
      [{ title: 'ok', due_date: '2026-02-30' }, 'due_date'],
      [{ title: 'ok', assignee_id: 999999 }, 'assignee_id'],
      [{ title: 'ok', labels: Array.from({ length: 11 }, (_, i) => `l${i}`) }, 'labels'],
      [{ title: 'ok', checklist: [{ text: '' }] }, 'checklist'],
      [{ title: 'ok', description: 'x'.repeat(5001) }, 'description'],
    ];
    for (const [body, field] of cases) {
      const r = await api.post('/tasks', body);
      expect(r.status, field).toBe(400);
      expect(r.body.field).toBe(field);
    }
    const r = await page.request.post('/api/tasks', { headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': (await (await page.request.get('/api/auth/me')).json()).csrf }, data: '{bad json' });
    expect(r.status()).toBe(400);
  });
});

test.describe('Edit, complete, undo', () => {
  test('edit priority + due date; history shows the exact change; survives reload', async ({ page }) => {
    const api = await apiFor(page);
    const t = `Pay electricity bill ${uid()}`;
    await createTaskApi(api, { title: t, priority: 'low' });
    await gotoView(page, '/tasks');
    await openTask(page, t);
    const d = drawer(page);
    await d.getByLabel('Priority').selectOption('urgent');
    await expect(d.getByText('Unsaved changes')).toBeVisible();
    await d.getByTestId('save-task').click();
    await expect(page.locator('.toast').filter({ hasText: 'Changes saved' })).toBeVisible();
    await d.getByRole('tab', { name: /History/ }).click();
    const hist = d.getByTestId('history');
    await expect(hist).toContainText('Priority:');
    await expect(hist.locator('del').first()).toHaveText('Low');
    await expect(hist.locator('ins').first()).toHaveText('Urgent');
    await page.reload();
    await expect(drawer(page).getByLabel('Priority')).toHaveValue('urgent');
  });

  test('complete with one tap, then Undo puts it back', async ({ page }) => {
    const api = await apiFor(page);
    const t = `Send payroll report ${uid()}`;
    await createTaskApi(api, { title: t });
    await gotoView(page, '/tasks');
    const r = row(page, t);
    await r.getByRole('checkbox', { name: /^Mark / }).click();
    await expect(r.getByRole('checkbox', { name: /^Mark / })).toHaveAttribute('aria-checked', 'true');
    await page.locator('.toast').filter({ hasText: 'moved to Done' }).getByRole('button', { name: 'Undo' }).click();
    await expect(row(page, t).getByRole('checkbox', { name: /^Mark / })).toHaveAttribute('aria-checked', 'false');
  });

  test('saved edit can be undone from the toast', async ({ page }) => {
    const api = await apiFor(page);
    const t = `Book meeting room ${uid()}`;
    await createTaskApi(api, { title: t, priority: 'medium' });
    await gotoView(page, '/tasks');
    await openTask(page, t);
    await drawer(page).getByLabel('Priority').selectOption('high');
    await drawer(page).getByTestId('save-task').click();
    await page.locator('.toast').filter({ hasText: 'Changes saved' }).getByRole('button', { name: 'Undo' }).click();
    await expect(page.locator('.toast').filter({ hasText: 'Change undone' })).toBeVisible();
    await expect(drawer(page).getByLabel('Priority')).toHaveValue('medium');
  });

  test('restore an earlier version from history (no history loss)', async ({ page }) => {
    const api = await apiFor(page);
    const t = `Update vendor contract ${uid()}`;
    const task = await createTaskApi(api, { title: t, description: 'Original notes' });
    await api.patch(`/tasks/${task.id}`, { version: task.version, description: 'Wrong notes' });
    await gotoView(page, '/tasks');
    await openTask(page, t);
    const d = drawer(page);
    await d.getByRole('tab', { name: /History/ }).click();
    await d.getByRole('button', { name: 'Restore this version' }).first().click();
    await page.getByRole('dialog').getByRole('button', { name: 'Restore', exact: true }).click();
    await expect(page.locator('.toast').filter({ hasText: 'Earlier version restored' })).toBeVisible();
    await d.getByRole('tab', { name: 'Details' }).click();
    await expect(d.getByLabel('Description')).toHaveValue('Original notes');
    await d.getByRole('tab', { name: /History/ }).click();
    await expect(d.getByTestId('history')).toContainText('restored an earlier version');
  });

  test('checklist: add, tick, save and see progress', async ({ page }) => {
    const api = await apiFor(page);
    const t = `Prepare new laptop ${uid()}`;
    await createTaskApi(api, { title: t, checklist: [{ text: 'Install OS' }, { text: 'Install antivirus' }] });
    await gotoView(page, '/tasks');
    await openTask(page, t);
    const d = drawer(page);
    await d.getByRole('checkbox', { name: 'Install OS' }).check();
    await d.getByLabel('New checklist item').fill('Enable disk encryption');
    await d.getByLabel('New checklist item').press('Enter');
    await expect(d.getByText('1/3 done')).toBeVisible();
    await d.getByTestId('save-task').click();
    await expect(page.locator('.toast').filter({ hasText: 'Changes saved' })).toBeVisible();
    await d.getByTestId('close-drawer').click();
    await expect(row(page, t)).toContainText('1/3');
  });

  test('comments: post one; NEGATIVE: empty comment is refused', async ({ page }) => {
    const api = await apiFor(page);
    const t = `Fix office wifi ${uid()}`;
    await createTaskApi(api, { title: t });
    await gotoView(page, '/tasks');
    await openTask(page, t);
    const d = drawer(page);
    await d.getByRole('tab', { name: /Comments/ }).click();
    await d.getByRole('button', { name: 'Post comment' }).click();
    await expect(d.getByText('Comment cannot be empty.')).toBeVisible();
    await d.getByLabel('Write a comment').fill('Router replaced, testing now.');
    await d.getByRole('button', { name: 'Post comment' }).click();
    await expect(d.getByTestId('comments')).toContainText('Router replaced, testing now.');
    await expect(d.getByRole('tab', { name: 'Comments (1)' })).toBeVisible();
  });

  test('recurring task: completing it creates the next one exactly once', async ({ page }) => {
    const api = await apiFor(page);
    const t = `Weekly backup check ${uid()}`;
    const task = await createTaskApi(api, { title: t, recurrence: 'weekly', due_date: localDate(0) });
    await gotoView(page, '/tasks');
    await row(page, t).first().getByRole('checkbox', { name: /^Mark / }).click();
    await expect(page.locator('.toast').filter({ hasText: 'next one has been created' })).toBeVisible();
    // Toggle back and complete again: must NOT create a duplicate.
    const cur = (await api.get(`/tasks/${task.id}`)).body.task;
    const r1 = await api.patch(`/tasks/${task.id}`, { version: cur.version, status: 'todo' });
    const r2 = await api.patch(`/tasks/${task.id}`, { version: r1.body.task.version, status: 'done' });
    expect(r2.body.spawnedId).toBeNull();
    const all = (await api.get(`/tasks?q=${encodeURIComponent(t)}`)).body;
    expect(all).toHaveLength(2);
    expect(all.find((x) => x.id !== task.id).due_date).toBe(localDate(7));
  });
});

test.describe('Delete and restore (no data loss)', () => {
  test('delete moves to trash; Undo brings it straight back', async ({ page }) => {
    const api = await apiFor(page);
    const t = `Old printer contract ${uid()}`;
    await createTaskApi(api, { title: t });
    await gotoView(page, '/tasks');
    await openTask(page, t);
    await drawer(page).getByTestId('delete-task').click();
    await expect(row(page, t)).toHaveCount(0);
    await page.locator('.toast').filter({ hasText: 'Moved' }).getByRole('button', { name: 'Undo' }).click();
    await expect(row(page, t)).toBeVisible();
  });

  test('restore from the Trash page keeps all fields and history', async ({ page }) => {
    const api = await apiFor(page);
    const t = `Archive 2025 invoices ${uid()}`;
    const task = await createTaskApi(api, { title: t, priority: 'high', checklist: [{ text: 'Scan', done: true }] });
    await api.del(`/tasks/${task.id}`);
    await gotoView(page, '/trash');
    const item = page.getByTestId('trash-list').locator(`[data-task-id="${task.id}"]`);
    await item.getByRole('button', { name: 'Restore' }).click();
    await expect(item).toHaveCount(0);
    const back = (await api.get(`/tasks/${task.id}`)).body;
    expect(back.task.deleted_at).toBeNull();
    expect(back.task.priority).toBe('high');
    expect(back.task.checklist[0].done).toBe(true);
    expect(back.history.map((h) => h.action)).toEqual(['restored', 'deleted', 'created']);
  });

  test('"Delete forever" asks once: Cancel keeps the task, Delete removes it (no typing needed)', async ({ page }) => {
    const api = await apiFor(page);
    const t = `Duplicate entry ${uid()}`;
    const task = await createTaskApi(api, { title: t });
    await api.del(`/tasks/${task.id}`);
    await gotoView(page, '/trash');
    const row = page.getByTestId('trash-list').locator(`[data-task-id="${task.id}"]`);
    await row.getByRole('button', { name: 'Delete forever' }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText(t);
    await expect(dlg.getByRole('textbox')).toHaveCount(0);
    // NEGATIVE: Cancel changes nothing.
    await dlg.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(row).toBeVisible();
    expect((await api.get('/tasks?deleted=1&sort=deleted')).body.some((x) => x.id === task.id)).toBe(true); // still in Trash
    await row.getByRole('button', { name: 'Delete forever' }).click();
    const confirm = page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true });
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(page.locator('.toast').filter({ hasText: 'deleted forever' })).toBeVisible();
    await expect(row).toHaveCount(0);
    // Audit trail still has the purge record.
    const audit = await api.get('/audit?action=task.purged');
    expect(audit.body.some((e) => e.target === `task:${task.id}`)).toBeTruthy();
  });

  test('NEGATIVE (API): cannot edit a trashed task or purge a live one', async ({ page }) => {
    test.skip(test.info().project.name !== 'Desktop 1440', 'API-level check');
    const api = await apiFor(page);
    const task = await createTaskApi(api, { title: `Live task ${uid()}` });
    expect((await api.del(`/tasks/${task.id}/permanent`, { confirmTitle: task.title })).status).toBe(400);
    await api.del(`/tasks/${task.id}`);
    const fresh = (await api.get(`/tasks/${task.id}`)).body.task;
    expect((await api.patch(`/tasks/${task.id}`, { version: fresh.version, title: 'x' })).status).toBe(409);
    expect((await api.del(`/tasks/${task.id}/permanent`, { confirmTitle: 'wrong' })).status).toBe(400);
  });
});

test.describe('Find', () => {
  test('search, filters and sort; filters are remembered after reload', async ({ page }) => {
    const api = await apiFor(page);
    const tag = uid();
    await createTaskApi(api, { title: `Alpha laptop ${tag}`, priority: 'urgent', category: 'it' });
    await createTaskApi(api, { title: `Beta chairs ${tag}`, priority: 'low', category: 'office' });
    await gotoView(page, '/tasks');
    await page.getByLabel('Search tasks').fill(tag);
    await expect(page.getByTestId('task-row')).toHaveCount(2);
    await page.getByLabel('Filter by priority').selectOption('urgent');
    await expect(page.getByTestId('task-row')).toHaveCount(1);
    await expect(page.getByTestId('task-row')).toContainText('Alpha laptop');
    await page.reload();
    await expect(page.getByLabel('Search tasks')).toHaveValue(tag);
    await expect(page.getByTestId('task-row')).toHaveCount(1);
    await page.getByRole('button', { name: 'Clear filters' }).first().click();
    await expect(page.getByLabel('Search tasks')).toHaveValue('');
  });

  test('NEGATIVE: search with no results shows a helpful empty state', async ({ page }) => {
    await gotoView(page, '/tasks');
    await page.getByLabel('Search tasks').fill(`zzz-no-such-task-${uid()}`);
    await expect(page.getByText('No tasks match')).toBeVisible();
    await page.getByLabel('Search tasks').fill('%_\\');  // SQL wildcard characters are treated literally
    await expect(page.getByText('No tasks match')).toBeVisible();
    await dismissToasts(page);
  });

  test('home dashboard cards link to the right filtered lists', async ({ page }) => {
    const api = await apiFor(page);
    const me = (await api.get('/auth/me')).body.user;
    const t = `Overdue renewal ${uid()}`;
    await createTaskApi(api, { title: t, due_date: localDate(-2), assignee_id: me.id });
    await gotoView(page, '/home');
    await page.getByTestId('stat-overdue').click();
    await expect(page.locator('[data-view="tasks"]')).toBeVisible();
    await expect(page.getByLabel('Filter by due date')).toHaveValue('overdue');
    await expect(row(page, t)).toContainText('overdue');
  });
});
