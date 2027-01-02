// Scenario group: the admin dashboard on every device.
import { test, expect } from '@playwright/test';
import { AUTH, ANON, apiFor, createUser, login, uid, gotoView, localDate } from './helpers.js';

async function adminApi(browser) {
  const ctx = await browser.newContext({ storageState: AUTH.admin });
  const api = await apiFor(await ctx.newPage());
  return { api, close: () => ctx.close() };
}

test.describe('Dashboard (admin)', () => {
  test.use({ storageState: AUTH.admin });

  test('shows live numbers, charts with a table view, what is coming up, and tiles lead to the work', async ({ page, browser }) => {
    const id = uid();
    const a = await adminApi(browser);
    await a.api.post('/tasks', { title: `Dash late ${id}`, due_date: localDate(-2) });
    await a.api.post('/tasks', { title: `Dash soon ${id}`, due_date: localDate(3) });
    await a.close();

    await gotoView(page, '/dashboard');
    const overdue = page.getByTestId('dash-overdue');
    await expect(overdue.locator('.num')).not.toHaveText('0');
    await expect(page.getByTestId('dash-attention').locator('[data-key="overdue"]')).toBeVisible();
    // The shared test database is busy, so check the lists' behaviour rather than one row.
    const upcomingRows = page.getByTestId('dash-upcoming').locator('li');
    await expect(upcomingRows.first()).toBeVisible();
    expect(await upcomingRows.count()).toBeLessThanOrEqual(15);
    await expect(page.getByTestId('dash-activity').locator('li').first()).toBeVisible();
    await expect(page.getByTestId('dash-weekly').locator('svg')).toBeVisible();
    await page.getByTestId('dash-status').getByText('Show as table').click();
    await expect(page.getByTestId('dash-status').locator('table')).toContainText('To do');
    await expect(page.getByTestId('dash-spent')).toBeVisible();
    await expect(page.getByTestId('dash-expenses')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);

    // A coming-up task opens in the editor; the Overdue tile opens the filtered task list.
    await page.getByTestId('dash-upcoming').locator('li[data-kind="task"] button').first().click();
    await expect(page.getByTestId('task-drawer')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('task-drawer')).toBeHidden();
    await overdue.click();
    await expect(page.locator('[data-view="tasks"]')).toBeVisible();
    await expect(page.getByTestId('task-row').filter({ hasText: `Dash late ${id}` })).toBeVisible();
    await expect(page.getByTestId('task-row').filter({ hasText: `Dash soon ${id}` })).toHaveCount(0);
  });
});

test.describe('Dashboard (roles)', () => {
  test.use(ANON);

  test('NEGATIVE: a member is shown no dashboard; a manager without expense access sees no money', async ({ page, browser }) => {
    const a = await adminApi(browser);
    const mem = await createUser(a.api, { role: 'member' });
    const mgr = await createUser(a.api, { role: 'manager' });
    await a.api.patch(`/users/${mgr.id}`, { expense_access: 'none' });
    await a.close();

    await login(page, mem.email, mem.password);
    await expect(page.locator('[data-view="home"]')).toBeVisible();
    await page.goto('/#/dashboard');
    await expect(page.getByText('Managers and admins only')).toBeVisible();
    expect((await page.request.get('/api/dashboard')).status()).toBe(403);

    await page.context().clearCookies();
    await login(page, mgr.email, mgr.password);
    await expect(page.locator('[data-view="home"]')).toBeVisible();
    await gotoView(page, '/dashboard');
    await expect(page.getByTestId('dash-open')).toBeVisible();
    await expect(page.getByTestId('dash-spent')).toHaveCount(0);
    await expect(page.getByTestId('dash-expenses')).toHaveCount(0);
  });
});
