// Scenario group: NO DATA LOSS / NO HISTORY LOSS.
// Drafts, unsaved-change guard, edit conflicts, network failure, session expiry.
import { test, expect } from '@playwright/test';
import { AUTH, ADMIN, ANON, apiFor, uid, drawer, openTask, gotoView, createTaskApi, login } from './helpers.js';

test.use({ storageState: AUTH.admin });

test('draft of a NEW task survives a page reload / crash', async ({ page }) => {
  const t = `Draft survives reload ${uid()}`;
  await gotoView(page, '/tasks');
  await page.locator('[data-view="tasks"]').getByRole('button', { name: 'New task' }).click();
  await drawer(page).getByLabel('Task title').fill(t);
  await drawer(page).getByLabel('Description').fill('Typed before the browser closed');
  await expect(drawer(page).getByText('draft kept on this device')).toBeVisible();
  await page.waitForTimeout(400); // debounce window
  page.once('dialog', (d) => d.accept()); // beforeunload prompt (if shown)
  await page.reload();
  // The open "new task" panel comes back by itself after reload, with the draft offered.
  const banner = drawer(page).getByTestId('draft-banner');
  await expect(banner).toBeVisible();
  await banner.getByRole('button', { name: 'Restore draft' }).click();
  await expect(drawer(page).getByLabel('Task title')).toHaveValue(t);
  await expect(drawer(page).getByLabel('Description')).toHaveValue('Typed before the browser closed');
  await drawer(page).getByTestId('save-task').click();
  await expect(page.locator('.toast').filter({ hasText: 'Task created' })).toBeVisible();
});

test('draft of an EXISTING task edit survives a reload', async ({ page }) => {
  const api = await apiFor(page);
  const t = `Edit draft ${uid()}`;
  await createTaskApi(api, { title: t, description: 'saved text' });
  await gotoView(page, '/tasks');
  await openTask(page, t);
  await drawer(page).getByLabel('Description').fill('half-written unsaved text');
  await page.waitForTimeout(400);
  page.once('dialog', (d) => d.accept());
  await page.reload();
  await expect(drawer(page).getByTestId('draft-banner')).toBeVisible();
  await expect(drawer(page).getByLabel('Description')).toHaveValue('saved text'); // nothing applied silently
  await drawer(page).getByRole('button', { name: 'Restore draft' }).click();
  await expect(drawer(page).getByLabel('Description')).toHaveValue('half-written unsaved text');
});

test('closing with unsaved changes asks first: Keep editing / Discard / Save', async ({ page }) => {
  const api = await apiFor(page);
  const t = `Unsaved guard ${uid()}`;
  await createTaskApi(api, { title: t });
  await gotoView(page, '/tasks');
  await openTask(page, t);
  const d = drawer(page);
  await d.getByLabel('Priority').selectOption('urgent');
  await d.getByTestId('close-drawer').click();
  const dlg = page.locator('[data-modal="unsaved"]');
  await expect(dlg).toBeVisible();
  await dlg.getByRole('button', { name: 'Keep editing' }).click();
  await expect(d.getByLabel('Priority')).toHaveValue('urgent');
  // Navigating to another page is guarded too.
  await page.evaluate(() => { location.hash = '#/board'; });
  await expect(dlg).toBeVisible();
  await dlg.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('[data-view="board"]')).toBeVisible();
  const saved = (await api.get(`/tasks?q=${encodeURIComponent(t)}`)).body[0];
  expect(saved.priority).toBe('urgent');
});

test('discarding unsaved changes really discards them (and the draft)', async ({ page }) => {
  const api = await apiFor(page);
  const t = `Discard check ${uid()}`;
  await createTaskApi(api, { title: t, priority: 'low' });
  await gotoView(page, '/tasks');
  await openTask(page, t);
  await drawer(page).getByLabel('Priority').selectOption('high');
  await page.keyboard.press('Escape');
  await page.locator('[data-modal="unsaved"]').getByRole('button', { name: 'Discard changes' }).click();
  await expect(drawer(page)).toHaveCount(0);
  await openTask(page, t);
  await expect(drawer(page).getByLabel('Priority')).toHaveValue('low');
  await expect(drawer(page).getByTestId('draft-banner')).toHaveCount(0);
});

test('two people edit the same task: conflict is detected, nobody is overwritten silently', async ({ browser }) => {
  const ctxA = await browser.newContext({ storageState: AUTH.admin });
  const ctxB = await browser.newContext({ storageState: AUTH.manager });
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();
  const api = await apiFor(a);
  const t = `Conflict ${uid()}`;
  await createTaskApi(api, { title: t, priority: 'low', description: 'v1' });
  await gotoView(a, '/tasks'); await openTask(a, t);
  await gotoView(b, '/tasks'); await openTask(b, t);

  await drawer(a).getByLabel('Description').fill('Admin wrote this');
  await drawer(a).getByTestId('save-task').click();
  await expect(a.locator('.toast').filter({ hasText: 'Changes saved' })).toBeVisible();

  await drawer(b).getByLabel('Priority').selectOption('urgent');
  await drawer(b).getByTestId('save-task').click();
  const dlg = b.locator('[data-modal="conflict"]');
  await expect(dlg).toBeVisible();
  await expect(dlg).toContainText('Your changes are still here');
  await dlg.getByRole('button', { name: 'Keep mine' }).click();
  await expect(b.locator('.toast').filter({ hasText: 'Changes saved' })).toBeVisible();

  const final = (await api.get(`/tasks?q=${encodeURIComponent(t)}`)).body[0];
  expect(final.priority).toBe('urgent');            // B's change kept
  expect(final.description).toBe('Admin wrote this'); // A's change NOT lost
  const hist = (await api.get(`/tasks/${final.id}`)).body.history;
  expect(hist.filter((h) => h.action === 'updated')).toHaveLength(2);
  await ctxA.close(); await ctxB.close();
});

test('conflict: "Use theirs" loads the latest version', async ({ browser }) => {
  const ctxA = await browser.newContext({ storageState: AUTH.admin });
  const a = await ctxA.newPage();
  const api = await apiFor(a);
  const t = `Use theirs ${uid()}`;
  const task = await createTaskApi(api, { title: t, description: 'v1' });
  await gotoView(a, '/tasks'); await openTask(a, t);
  await api.patch(`/tasks/${task.id}`, { version: task.version, description: 'server v2' });
  await drawer(a).getByLabel('Description').fill('my local v2');
  await drawer(a).getByTestId('save-task').click();
  await a.locator('[data-modal="conflict"]').getByRole('button', { name: 'Use theirs' }).click();
  await expect(drawer(a).getByLabel('Description')).toHaveValue('server v2');
  await ctxA.close();
});

test('server unreachable while saving: error shown, edits stay, retry succeeds', async ({ page }) => {
  const api = await apiFor(page);
  const t = `Offline save ${uid()}`;
  await createTaskApi(api, { title: t });
  await gotoView(page, '/tasks');
  await openTask(page, t);
  await page.route('**/api/tasks/*', (route) => (route.request().method() === 'PATCH' ? route.abort('internetdisconnected') : route.continue()));
  await drawer(page).getByLabel('Description').fill('Written while offline');
  await drawer(page).getByTestId('save-task').click();
  await expect(page.locator('.toast.error')).toContainText("Can't reach the server");
  await expect(drawer(page).getByLabel('Description')).toHaveValue('Written while offline');
  await expect(drawer(page).getByText('Unsaved changes')).toBeVisible();
  await page.unroute('**/api/tasks/*');
  await drawer(page).getByTestId('save-task').click();
  await expect(page.locator('.toast').filter({ hasText: 'Changes saved' })).toBeVisible();
  const saved = (await api.get(`/tasks?q=${encodeURIComponent(t)}`)).body[0];
  expect(saved.description).toBe('Written while offline');
});

test('offline banner appears when the device loses connection', async ({ page, context }) => {
  await gotoView(page, '/home');
  await context.setOffline(true);
  await expect(page.getByText("You're offline")).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByText("You're offline")).toBeHidden();
});

test('session expires mid-edit: user signs in again and the draft is still there', async ({ browser }) => {
  const ctx = await browser.newContext(ANON);
  const page = await ctx.newPage();
  await login(page, ADMIN.email, ADMIN.password);
  await expect(page.locator('[data-view="home"]')).toBeVisible();
  const api = await apiFor(page);
  const t = `Session expiry ${uid()}`;
  const task = await createTaskApi(api, { title: t });
  await page.goto(`/#/tasks?task=${task.id}`);
  await drawer(page).getByLabel('Description').fill('Important notes typed before timeout');
  await page.waitForTimeout(400);
  await ctx.clearCookies(); // simulate expired session
  await drawer(page).getByTestId('save-task').click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await page.getByLabel('Email').fill(ADMIN.email);
  await page.getByLabel('Password', { exact: true }).fill(ADMIN.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(drawer(page).getByTestId('draft-banner')).toBeVisible();
  await drawer(page).getByRole('button', { name: 'Restore draft' }).click();
  await expect(drawer(page).getByLabel('Description')).toHaveValue('Important notes typed before timeout');
  await ctx.close();
});

test('unsaved comment text is kept if the panel is closed', async ({ page }) => {
  const api = await apiFor(page);
  const t = `Comment draft ${uid()}`;
  await createTaskApi(api, { title: t });
  await gotoView(page, '/tasks');
  await openTask(page, t);
  await drawer(page).getByRole('tab', { name: /Comments/ }).click();
  await drawer(page).getByLabel('Write a comment').fill('Half a thought');
  await drawer(page).getByTestId('close-drawer').click();
  await openTask(page, t);
  await drawer(page).getByRole('tab', { name: /Comments/ }).click();
  await expect(drawer(page).getByLabel('Write a comment')).toHaveValue('Half a thought');
});

test('history is permanent: every action is recorded in order', async ({ page }) => {
  test.skip(test.info().project.name !== 'Desktop 1440', 'API-level check');
  const api = await apiFor(page);
  const task = await createTaskApi(api, { title: `History ${uid()}` });
  let v = task.version;
  v = (await api.patch(`/tasks/${task.id}`, { version: v, status: 'in_progress' })).body.task.version;
  v = (await api.patch(`/tasks/${task.id}`, { version: v, priority: 'high' })).body.task.version;
  await api.del(`/tasks/${task.id}`);
  await api.post(`/tasks/${task.id}/restore`);
  const hist = (await api.get(`/tasks/${task.id}`)).body.history.map((h) => h.action).reverse();
  expect(hist).toEqual(['created', 'updated', 'updated', 'deleted', 'restored']);
  // A no-op save does not create noise in history.
  const cur = (await api.get(`/tasks/${task.id}`)).body.task;
  await api.patch(`/tasks/${task.id}`, { version: cur.version, priority: 'high' });
  expect((await api.get(`/tasks/${task.id}`)).body.history).toHaveLength(5);
});
