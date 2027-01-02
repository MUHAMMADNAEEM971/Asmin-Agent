// Scenario group: every device / screen size. Layout, touch, board, calendar, theme, accessibility.
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { AUTH, ANON, apiFor, uid, quickAdd, row, drawer, gotoView, createTaskApi, isMobile, localDate } from './helpers.js';

test.use({ storageState: AUTH.admin });

const PAGES = ['/home', '/tasks', '/board', '/calendar', '/templates', '/trash', '/users', '/audit', '/settings'];

test('no page scrolls sideways on this screen size', async ({ page }) => {
  for (const p of PAGES) {
    await gotoView(page, p);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `${p} overflows horizontally by ${overflow}px`).toBeLessThanOrEqual(1);
  }
});

test('right navigation for the device: sidebar on laptop, bottom bar + add button on phone', async ({ page }) => {
  await gotoView(page, '/home');
  if (isMobile(page)) {
    await expect(page.locator('.sidebar')).toBeHidden();
    await expect(page.locator('.bottomnav')).toBeVisible();
    await expect(page.getByTestId('fab')).toBeVisible();
    await page.locator('.bottomnav').getByRole('link', { name: 'Board' }).click();
    await expect(page.locator('[data-view="board"]')).toBeVisible();
    await page.locator('.bottomnav').getByRole('button', { name: 'More pages' }).click();
    await page.getByRole('dialog', { name: 'More pages' }).getByRole('link', { name: 'Settings' }).click();
    await expect(page.locator('[data-view="settings"]')).toBeVisible();
  } else {
    await expect(page.locator('.sidebar')).toBeVisible();
    await expect(page.locator('.bottomnav')).toBeHidden();
    await page.locator('.sidebar').getByRole('link', { name: 'Calendar' }).click();
    await expect(page.locator('[data-view="calendar"]')).toBeVisible();
  }
});

test('add a task the natural way on this device', async ({ page }) => {
  const t = `Device add ${uid()}`;
  await gotoView(page, '/tasks');
  await quickAdd(page, `${t} today !high`);
  await expect(row(page, t)).toContainText('Today');
});

test('task panel fits the screen and Save is reachable', async ({ page }) => {
  const api = await apiFor(page);
  const t = `Panel fit ${uid()}`;
  await createTaskApi(api, { title: t });
  await gotoView(page, '/tasks');
  await row(page, t).locator('.t-title').click();
  const box = await drawer(page).boundingBox();
  const vp = page.viewportSize();
  expect(box.width).toBeLessThanOrEqual(vp.width + 1);
  await expect(drawer(page).getByTestId('save-task')).toBeInViewport();
});

test('phone-sized buttons are big enough to tap (>= 40px)', async ({ page }) => {
  test.skip(!isMobile(page), 'touch sizing applies to phones/tablets');
  await gotoView(page, '/tasks');
  for (const loc of [page.getByTestId('fab'), page.locator('.bottomnav a').first(), page.locator('[data-view="tasks"]').getByRole('button', { name: 'New task' })]) {
    const b = await loc.boundingBox();
    expect(b.height).toBeGreaterThanOrEqual(40);
  }
});

test('board: move a card with the menu (works with touch and keyboard)', async ({ page }) => {
  const api = await apiFor(page);
  const t = `Board move ${uid()}`;
  const task = await createTaskApi(api, { title: t });
  await gotoView(page, '/board');
  const card = page.locator(`[data-testid="board-card"][data-task-id="${task.id}"]`);
  await card.scrollIntoViewIfNeeded();
  await card.getByRole('button', { name: /Move or edit/ }).click();
  await page.getByRole('menuitem', { name: 'Move to Review' }).click();
  await expect(page.locator('section[data-status="review"]').locator(`[data-task-id="${task.id}"]`)).toBeVisible();
  expect((await api.get(`/tasks/${task.id}`)).body.task.status).toBe('review');
});

test('board: drag and drop between columns (laptop)', async ({ page }) => {
  test.skip(isMobile(page), 'mouse drag on laptops; phones use the Move menu');
  const api = await apiFor(page);
  const t = `Drag me ${uid()}`;
  // Oldest due date sorts it to the top of "To do", so it is on screen.
  const task = await createTaskApi(api, { title: t, due_date: '2000-01-01' });
  await gotoView(page, '/board');
  const card = page.locator(`[data-testid="board-card"][data-task-id="${task.id}"]`);
  await card.dragTo(page.locator('section[data-status="in_progress"]'), { targetPosition: { x: 40, y: 16 } }); // column header: no scrolling mid-drag
  await expect(page.locator('section[data-status="in_progress"]').locator(`[data-task-id="${task.id}"]`)).toBeVisible();
  await expect.poll(async () => (await api.get(`/tasks/${task.id}`)).body.task.status).toBe('in_progress');
});

test('calendar: tap a day to see its tasks, add a task on that day', async ({ page }) => {
  const api = await apiFor(page);
  const t = `Calendar item ${uid()}`;
  const due = localDate(1);
  await createTaskApi(api, { title: t, due_date: due });
  await gotoView(page, '/calendar');
  const cell = page.locator(`.cal-day[data-date="${due}"]`);
  if (!(await cell.count())) await page.getByRole('button', { name: 'Next month' }).click(); // tomorrow is next month
  await page.locator(`.cal-day[data-date="${due}"] .cal-num`).click(); // the day number, not a task chip
  await expect(page.getByTestId('day-tasks')).toContainText(t);
  await page.getByRole('button', { name: 'Add on this day' }).click();
  await expect(drawer(page).getByLabel('Due date')).toHaveValue(due);
});

test('dark mode toggle is remembered after reload', async ({ page }) => {
  await gotoView(page, '/home');
  const before = await page.evaluate(() => document.documentElement.dataset.theme);
  await page.getByRole('button', { name: 'Toggle dark mode' }).click();
  const after = await page.evaluate(() => document.documentElement.dataset.theme);
  expect(after).not.toBe(before);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', after);
});

test('keyboard shortcuts: N = quick add, ? = help (laptop)', async ({ page }) => {
  test.skip(isMobile(page), 'keyboard shortcuts are for laptops');
  await gotoView(page, '/home');
  await page.keyboard.press('n');
  await expect(page.locator('.topbar').getByTestId('quickadd-input')).toBeFocused();
  await page.keyboard.press('Escape');
  await page.locator('body').click({ position: { x: 5, y: 300 } });
  await page.keyboard.press('Shift+?');
  await expect(page.locator('[data-modal="shortcuts"]')).toBeVisible();
});

for (const [name, path] of [['home', '/home'], ['tasks list', '/tasks'], ['board', '/board'], ['calendar', '/calendar'], ['expenses', '/expenses'], ['reports', '/reports']]) {
  test(`accessibility (axe): no serious issues on ${name}`, async ({ page }) => {
    // Scanning a long list twice (light + dark) on a busy test machine can pass 45 s; the scan itself is unchanged.
    test.slow();
    await gotoView(page, path);
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
      await page.waitForTimeout(300); // let colour transitions finish before measuring contrast
      const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
      const bad = results.violations.filter((v) => ['serious', 'critical'].includes(v.impact));
      expect(bad.map((v) => `${theme}: ${v.id} → ${v.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
    }
  });
}

test('accessibility (axe): task editor and sign-in page', async ({ page, browser }) => {
  const api = await apiFor(page);
  const task = await createTaskApi(api, { title: `Axe ${uid()}`, checklist: [{ text: 'One' }] });
  await page.goto(`/#/tasks?task=${task.id}`);
  await expect(drawer(page).getByLabel('Task title')).toBeVisible();
  // The drawer fades in; measure colours only once it is fully shown (mid-fade text looks low-contrast).
  await page.waitForFunction(() => document.getAnimations().every((x) => x.playState !== 'running'));
  let r = await new AxeBuilder({ page }).include('[data-testid="task-drawer"]').withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(r.violations.filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => v.id)).toEqual([]);
  const anon = await (await browser.newContext(ANON)).newPage();
  await anon.goto('/');
  await expect(anon.getByRole('button', { name: 'Sign in' })).toBeVisible();
  r = await new AxeBuilder({ page: anon }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(r.violations.filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => v.id)).toEqual([]);
});
