// Scenario group: Home ("My work"), staying signed in, new-release refresh, install and storage cards.
import { test, expect } from '@playwright/test';
import { AUTH, ANON, apiFor, createUser, login, uid, localDate, isMobile } from './helpers.js';

async function adminApi(browser) {
  const ctx = await browser.newContext({ storageState: AUTH.admin });
  const api = await apiFor(await ctx.newPage());
  return { api, close: () => ctx.close() };
}

test.describe('Home: My work', () => {
  test.use(ANON);

  test('work is grouped into Overdue, Today, Next 7 days, Later and No date; Later and No date start folded', async ({ page, browser }) => {
    const a = await adminApi(browser);
    const me = await createUser(a.api, { role: 'member' });
    const id = uid();
    const mk = (title, due) => a.api.post('/tasks', { title: `${title} ${id}`, due_date: due, assignee_id: me.id });
    await mk('Late', localDate(-2));
    await mk('Now', localDate(0));
    await mk('Soon', localDate(3));
    await mk('Far', localDate(30));
    await mk('Whenever', null);
    const done = (await mk('Finished', localDate(0))).body;
    await a.api.patch(`/tasks/${done.id}`, { version: done.version, status: 'done' });
    await a.close();

    await login(page, me.email, me.password);
    const sec = (k) => page.locator(`[data-section="${k}"]`);
    await expect(sec('overdue')).toContainText(`Late ${id}`);
    await expect(sec('today')).toContainText(`Now ${id}`);
    await expect(sec('week')).toContainText(`Soon ${id}`);
    await expect(sec('later')).not.toHaveAttribute('open', '');
    await expect(sec('none')).not.toHaveAttribute('open', '');
    await sec('later').locator('summary').click();
    await expect(sec('later').getByText(`Far ${id}`)).toBeVisible();
    // The fold choice is remembered.
    await page.reload();
    await expect(sec('later')).toHaveAttribute('open', '');
    await expect(page.getByTestId('stat-overdue')).toContainText('1');
    await expect(page.getByTestId('stat-today')).toContainText('1');
    // NEGATIVE: done work, the old welcome banner and the word "null" are not on Home.
    await expect(page.locator('[data-view="home"]')).not.toContainText(`Finished ${id}`);
    await expect(page.locator('.welcome')).toHaveCount(0);
    await expect(page.locator('[data-view="home"]')).not.toContainText(/\bnull\b/);
  });

  test('"Created by me" lists work handed to others; long sections show 5 and "Show more"', async ({ page, browser }) => {
    const a = await adminApi(browser);
    const boss = await createUser(a.api, { role: 'manager' });
    const helper = await createUser(a.api, { role: 'member' });
    await a.close();
    await login(page, boss.email, boss.password);
    await expect(page.locator('[data-view="home"]')).toBeVisible();
    const api = await apiFor(page);
    const id = uid();
    for (let i = 1; i <= 7; i += 1) await api.post('/tasks', { title: `Handed ${i} ${id}`, due_date: localDate(0), assignee_id: helper.id });
    await api.post('/tasks', { title: `Own ${id}`, due_date: localDate(0), assignee_id: boss.id });
    await page.reload();
    await page.getByTestId('home-tab-delegated').click();
    const today = page.locator('[data-section="today"]');
    await expect(today.locator('[data-testid="task-row"]')).toHaveCount(5);
    await today.getByRole('button', { name: 'Show 2 more' }).click();
    await expect(today.locator('[data-testid="task-row"]')).toHaveCount(7);
    // NEGATIVE: my own task is not "created by me for others".
    await expect(today).not.toContainText(`Own ${id}`);
    await page.getByTestId('home-tab-mine').click();
    await expect(page.locator('[data-section="today"]')).toContainText(`Own ${id}`);
    await expect(page.locator('[data-section="today"]')).not.toContainText(`Handed 1 ${id}`);
    await expect(page.getByTestId('team-card')).toBeVisible();
  });

  test('NEGATIVE: an empty Home says you are caught up; members get no team card; the setup list can be hidden', async ({ page, browser }) => {
    const a = await adminApi(browser);
    const me = await createUser(a.api, { role: 'member' });
    await a.close();
    await login(page, me.email, me.password);
    await expect(page.locator('[data-view="home"]')).toContainText('You are all caught up');
    await expect(page.getByTestId('team-card')).toHaveCount(0);
    const setup = page.getByTestId('setup-card');
    await expect(setup).toContainText('Turn on two-step sign-in');
    await page.getByTestId('setup-dismiss').click();
    await expect(setup).toHaveCount(0);
    await page.reload();
    await expect(page.locator('[data-view="home"]')).toBeVisible();
    await expect(page.getByTestId('setup-card')).toHaveCount(0);
  });
});

test.describe('Staying signed in', () => {
  test.use(ANON);

  test('"Keep me signed in" is off by default: the sign-in ends when the browser closes', async ({ page, browser }) => {
    const a = await adminApi(browser);
    const me = await createUser(a.api, { role: 'member' });
    await a.close();
    await page.goto('/');
    await expect(page.getByTestId('remember')).not.toBeChecked();
    await login(page, me.email, me.password);
    await expect(page.locator('[data-view="home"]')).toBeVisible();
    const sid = (await page.context().cookies()).find((c) => c.name === 'sid');
    expect(sid.expires).toBe(-1); // browser-session cookie: gone when the browser closes
    // "Closing the browser": a new browser with the same saved cookies minus session cookies is signed out.
    const kept = (await page.context().cookies()).filter((c) => c.expires !== -1);
    const ctx = await browser.newContext(ANON);
    await ctx.addCookies(kept);
    const p2 = await ctx.newPage();
    await p2.goto('/');
    await expect(p2.getByRole('button', { name: 'Sign in' })).toBeVisible();
    await ctx.close();
  });

  test('ticking "Keep me signed in" gives a 30-day cookie that survives closing the browser', async ({ browser }) => {
    const a = await adminApi(browser);
    const me = await createUser(a.api, { role: 'member' });
    await a.close();
    const ctx = await browser.newContext(ANON);
    const p = await ctx.newPage();
    await p.goto('/');
    await p.getByTestId('remember').check();
    await p.getByLabel('Email').fill(me.email);
    await p.getByLabel('Password', { exact: true }).fill(me.password);
    await p.getByRole('button', { name: 'Sign in' }).click();
    await expect(p.locator('[data-view="home"]')).toBeVisible();
    const kept = (await ctx.cookies()).filter((c) => c.expires !== -1);
    const sid = kept.find((c) => c.name === 'sid');
    expect(sid.expires * 1000 - Date.now()).toBeGreaterThan(29 * 86400000);
    await ctx.close();
    const ctx2 = await browser.newContext(ANON);
    await ctx2.addCookies(kept);
    const p2 = await ctx2.newPage();
    await p2.goto('/');
    await expect(p2.locator('[data-view="home"]')).toBeVisible();
    await ctx2.close();
  });
});

test.describe('New release', () => {
  test.use({ storageState: AUTH.member });

  test('a new build shows "Refresh"; refreshing keeps you signed in', async ({ page }) => {
    await page.goto('/#/home');
    await expect(page.locator('[data-view="home"]')).toBeVisible();
    await page.route('**/api/version', (r) => r.fulfill({ json: { build: 'feedfacecafe' } }));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const bar = page.getByTestId('update-bar');
    await expect(bar).toContainText('A new version of Opsly is ready');
    await page.unroute('**/api/version');
    await bar.getByTestId('update-refresh').click();
    await expect(page.locator('[data-view="home"]')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toHaveCount(0);
  });

  test('NEGATIVE: the same build shows nothing; a failed check shows nothing', async ({ page }) => {
    await page.goto('/#/home');
    await expect(page.locator('[data-view="home"]')).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.route('**/api/version', (r) => r.fulfill({ status: 503, body: 'restarting' }));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForTimeout(300);
    await expect(page.getByTestId('update-bar')).toHaveCount(0);
  });
});

test.describe('Settings: install and data storage', () => {
  test('admins see install help and where the data is kept', async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: AUTH.admin });
    const page = await ctx.newPage();
    await page.goto('/#/settings');
    await expect(page.getByTestId('install-section')).toContainText('Install the app');
    await expect(page.getByTestId('storage-section')).toContainText('Data storage');
    await expect(page.getByTestId('storage-data-id')).toHaveText(/^[0-9a-f]{12}$|^—$/);
    await expect(page.getByTestId('download-db-backup')).toHaveAttribute('href', '/api/system/backup');
    const res = await page.request.get('/api/system/backup');
    expect(res.status()).toBe(200);
    expect(res.headers()['content-disposition']).toMatch(/opsly-backup-\d{4}-\d{2}-\d{2}\.db/);
    expect((await res.body()).subarray(0, 15).toString()).toBe('SQLite format 3');
    await ctx.close();
  });

  test('NEGATIVE: members get install help but no storage details', async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: AUTH.member });
    const page = await ctx.newPage();
    await page.goto('/#/settings');
    await expect(page.getByTestId('install-section')).toBeVisible();
    await expect(page.getByTestId('storage-section')).toHaveCount(0);
    await expect(page.getByTestId('download-db-backup')).toHaveCount(0);
    expect((await page.request.get('/api/system/backup')).status()).toBe(403);
    expect((await (await apiFor(page)).get('/system/storage')).status).toBe(403);
    await ctx.close();
  });
});
