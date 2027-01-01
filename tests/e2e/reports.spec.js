// Scenario group: reports and audit log export (positive and negative).
import { test, expect } from '@playwright/test';
import { AUTH, ANON, apiFor, createTaskApi, createUser, localDate, login, uid } from './helpers.js';

test.describe('Reports', () => {
  test.use({ storageState: AUTH.admin });

  test('shows tiles and charts with a table view, changes period, and downloads CSV and Excel', async ({ page }) => {
    const api = await apiFor(page);
    await createTaskApi(api, { title: uid('Overdue for report'), due_date: localDate(-3), category: 'finance' });
    const done = await createTaskApi(api, { title: uid('Done for report'), priority: 'high' });
    expect((await api.patch(`/tasks/${done.id}`, { status: 'done', version: done.version })).status).toBe(200);

    await page.goto('/#/reports');
    await expect(page.getByTestId('report-completed')).toBeVisible();
    expect(Number(await page.getByTestId('report-overdue-now').locator('.num').textContent())).toBeGreaterThan(0);
    const weekly = page.getByTestId('chart-weekly');
    await expect(weekly.locator('svg .mark-1').first()).toBeAttached();
    await expect(weekly.locator('.chart-legend')).toContainText('Completed');
    // Every chart has a table view, so colour is never the only way to read it.
    await page.getByTestId('chart-category').getByText('Show as table').click();
    await expect(page.getByTestId('chart-category').locator('table')).toContainText('Finance');

    await page.getByTestId('report-period').selectOption('90');
    await expect(page.getByTestId('report-completed')).toBeVisible();

    for (const [btn, ext] of [['report-csv', '.csv'], ['report-xlsx', '.xlsx'], ['report-pdf', '.pdf']]) {
      const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId(btn).click()]);
      expect(dl.suggestedFilename()).toMatch(new RegExp(`^opsly-report-.*90d\\${ext}$`));
    }
    const csv = await page.request.get('/api/reports/export?format=csv&days=30');
    const text = await csv.text();
    expect(text).toContain('"Section","Name","Open","Overdue"');
    expect(text).toContain('"Category","Finance"');
  });

  test('admin exports the audit log as CSV and Excel, filtered; the export is itself audited', async ({ page }) => {
    await page.goto('/#/audit');
    await expect(page.getByTestId('audit-export')).toBeVisible();
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('audit-csv').click()]);
    expect(dl.suggestedFilename()).toMatch(/^opsly-audit-.*\.csv$/);
    const [x] = await Promise.all([page.waitForEvent('download'), page.getByTestId('audit-xlsx').click()]);
    expect(x.suggestedFilename()).toMatch(/\.xlsx$/);

    const res = await page.request.get('/api/audit/export?format=csv&action=auth.login');
    const lines = (await res.text()).trim().split(/\r?\n/);
    expect(lines[0]).toContain('"Action"');
    expect(lines.slice(1).every((l) => l.includes('"auth.login'))).toBe(true);
    const api = await apiFor(page);
    const log = (await api.get('/audit?action=export.audit')).body;
    expect(log.length).toBeGreaterThan(0);
  });

  test('NEGATIVE: bad period, format and date range are refused; the form checks dates', async ({ page }) => {
    for (const url of ['/api/reports?days=3', '/api/reports?days=999', '/api/reports/export?format=docx',
      '/api/audit/export?format=json', '/api/audit/export?format=csv&from=2026-05-01&to=2026-04-01',
      '/api/audit/export?format=csv&from=yesterday', "/api/audit/export?format=csv&action=x'--"]) {
      expect((await page.request.get(url)).status(), url).toBe(400);
    }
    await page.goto('/#/audit');
    await page.locator('input[name="audit-from"]').fill('2026-05-02');
    await page.locator('input[name="audit-to"]').fill('2026-05-01');
    await page.getByTestId('audit-csv').click();
    await expect(page.getByTestId('audit-export').getByRole('alert')).toContainText('"From" must be on or before "To"');
  });
});

test.describe('Reports access', () => {
  test('NEGATIVE: members cannot see reports or export the audit log; managers can see reports but not the audit export', async ({ browser }) => {
    const admin = await browser.newContext({ storageState: AUTH.admin });
    const adminApi = await apiFor(await admin.newPage());
    const manager = await createUser(adminApi, { role: 'manager' });
    await admin.close();

    const m = await browser.newContext({ storageState: AUTH.member });
    const page = await m.newPage();
    expect((await page.request.get('/api/reports')).status()).toBe(403);
    expect((await page.request.get('/api/reports/export?format=csv')).status()).toBe(403);
    expect((await page.request.get('/api/audit/export?format=csv')).status()).toBe(403);
    await page.goto('/#/reports');
    await expect(page.getByText('Managers and admins only')).toBeVisible();
    await expect(page.locator('.sidebar a[data-path="/reports"]')).toHaveCount(0);
    await m.close();

    const g = await browser.newContext(ANON);
    const gp = await g.newPage();
    await login(gp, manager.email, manager.password);
    await expect(gp.locator('[data-view="home"]')).toBeVisible();
    expect((await gp.request.get('/api/reports?days=30')).status()).toBe(200);
    expect((await gp.request.get('/api/audit/export?format=csv')).status()).toBe(403);
    await g.close();

    const anon = await browser.newContext(ANON);
    expect((await anon.request.get('/api/reports')).status()).toBe(401);
    await anon.close();
  });
});
