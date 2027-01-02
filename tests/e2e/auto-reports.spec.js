// Scenario group: automatic Daily / Weekly / Monthly reports (Reports → Automatic reports).
import { test, expect } from '@playwright/test';
import { AUTH, apiFor, localDate } from './helpers.js';

const openAuto = async (page) => {
  await page.goto('/#/reports');
  await page.locator('[data-tab=auto]').click();
  await expect(page.getByTestId('auto-schedules')).toBeVisible();
};

test.describe('Automatic reports (admin)', () => {
  test.use({ storageState: AUTH.admin });

  test('switch on the daily report: the latest one is made at once, with PDF and Excel, and shows on the dashboard', async ({ page }, info) => {
    // The schedule is one shared setting; change it from one device only so parallel runs don't collide.
    test.skip(info.project.name !== 'Desktop 1440', 'shared schedule is changed on one device');
    const api = await apiFor(page);
    const cur = (await api.get('/auto-reports')).body.schedules.find((s) => s.kind === 'daily');
    if (cur.enabled) expect((await api.put('/auto-reports/schedules/daily', { enabled: false, version: cur.version })).status).toBe(200);
    await openAuto(page);
    await expect(page.getByTestId('sched-daily-next')).toHaveText('Off');
    await page.getByTestId('sched-daily-on').check();
    await expect(page.getByTestId('sched-daily-next')).toContainText('Next:');
    const row = page.getByTestId('run-row').filter({ hasText: 'Daily report' }).filter({ hasText: 'Automatic' }).first(); // other screen sizes may add manual ones at the same time
    await expect(row).toContainText('Automatic');
    const pdf = await page.request.get(await row.getByTestId('run-pdf').getAttribute('href'));
    expect(pdf.headers()['content-type']).toContain('application/pdf');
    expect((await pdf.body()).subarray(0, 4).toString()).toBe('%PDF');
    const xlsx = await page.request.get(await row.getByTestId('run-xlsx').getAttribute('href'));
    expect((await xlsx.body()).subarray(0, 2).toString()).toBe('PK');
    await page.goto('/#/dashboard');
    await expect(page.getByTestId('dash-reports')).toContainText('Daily ·');
    // The bell has a "report is ready" notice.
    const bell = (await (await page.request.get('/api/notifications')).json());
    expect(JSON.stringify(bell)).toContain('is ready');
    // Switch it off again: no next run.
    await openAuto(page);
    await page.getByTestId('sched-daily-on').uncheck();
    await expect(page.getByTestId('sched-daily-next')).toHaveText('Off');
  });

  test('make a report now for last week, open it and see the summary', async ({ page }) => {
    await openAuto(page);
    await page.getByTestId('run-now').click();
    await page.getByTestId('run-now-form').getByLabel('Period').selectOption('weekly');
    await page.getByTestId('run-now-save').click();
    const row = page.getByTestId('run-row').filter({ hasText: 'Weekly report' }).first();
    await expect(row).toContainText('Made by hand');
    await row.locator('button.link-like').click();
    const detail = page.getByTestId('run-detail');
    await expect(detail).toContainText('Summary');
    await expect(detail).toContainText('Overdue now');
    await expect(detail).toContainText('Spent (petty cash)');
    await page.keyboard.press('Escape');
    await expect(detail).toBeHidden();
  });

  test('NEGATIVE: a custom period that ends before it starts is refused with a message', async ({ page }) => {
    await openAuto(page);
    await page.getByTestId('run-now').click();
    const form = page.getByTestId('run-now-form');
    await form.getByLabel('Period').selectOption('custom');
    await form.getByLabel('First day').fill(localDate(-1));
    await form.getByLabel('Last day').fill(localDate(-5));
    await page.getByTestId('run-now-save').click();
    await expect(form.getByLabel('Last day')).toHaveAttribute('aria-invalid', 'true');
    await expect(form).toContainText('before the first day');
  });
});

test.describe('Automatic reports (other roles)', () => {
  test('NEGATIVE: a manager sees saved reports but cannot change the schedule or make one; a member is refused', async ({ browser }) => {
    const admin = await browser.newContext({ storageState: AUTH.admin });
    const aApi = await apiFor(await admin.newPage());
    expect((await aApi.post('/auto-reports/run', { kind: 'daily', timezone: 'UTC' })).status).toBe(201);
    await admin.close();

    const mgr = await browser.newContext({ storageState: AUTH.manager });
    const page = await mgr.newPage();
    await openAuto(page);
    await expect(page.getByTestId('sched-daily-on')).toHaveCount(0);
    await expect(page.getByTestId('run-now')).toHaveCount(0);
    await expect(page.getByTestId('run-row').first()).toBeVisible();
    const mApi = await apiFor(page);
    expect((await mApi.post('/auto-reports/run', { kind: 'daily' })).status).toBe(403);
    await mgr.close();

    const mem = await browser.newContext({ storageState: AUTH.member });
    const memApi = await apiFor(await mem.newPage());
    expect((await memApi.get('/auto-reports')).status).toBe(403);
    await mem.close();
  });
});
