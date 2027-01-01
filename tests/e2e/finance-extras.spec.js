// Scenario group: invoice files on bills, and the yearly expense summary.
import { test, expect } from '@playwright/test';
import { AUTH, apiFor, uid, localDate } from './helpers.js';

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

test.describe('Bills and expenses extras (admin)', () => {
  test.use({ storageState: AUTH.admin });

  test('attach an invoice PDF to a bill, see the count, open the list and remove it', async ({ page }) => {
    const api = await apiFor(page);
    const amount = 10000 + Math.floor(Math.random() * 80000);
    const ref = `INV-${uid()}`;
    expect((await api.post('/bills', { kind: 'water', amount, due_date: localDate(20), account_no: ref })).status).toBe(201);
    await page.goto('/#/office');
    await page.locator('[data-tab=bills]').click();
    const row = page.getByTestId('bill-row').filter({ hasText: ref });
    await row.getByTestId('bill-files').click();
    await expect(page.getByTestId('bill-file-list')).toContainText('No invoice yet');
    await page.getByTestId('bill-file-input').setInputFiles({ name: 'water-invoice.pdf', mimeType: 'application/pdf', buffer: PDF });
    await expect(page.getByTestId('bill-file')).toHaveCount(1);
    await expect(page.getByTestId('bill-file')).toContainText('water-invoice.pdf');
    const href = await page.getByTestId('bill-file').getByRole('link', { name: /Download/ }).getAttribute('href');
    expect((await (await page.request.get(href)).body()).subarray(0, 4).toString()).toBe('%PDF');
    await page.keyboard.press('Escape');
    await expect(row.getByTestId('bill-files')).toContainText('1');
    await row.getByTestId('bill-files').click();
    await page.getByTestId('bill-file').getByRole('button', { name: /Remove/ }).click();
    await expect(page.getByTestId('bill-file')).toHaveCount(0);
  });

  test('NEGATIVE: a file type that is not allowed is refused with a message', async ({ page }) => {
    const api = await apiFor(page);
    const ref = `NEG-${uid()}`;
    await api.post('/bills', { kind: 'gas', amount: 500, due_date: localDate(20), account_no: ref });
    await page.goto('/#/office');
    await page.locator('[data-tab=bills]').click();
    await page.getByTestId('bill-row').filter({ hasText: ref }).getByTestId('bill-files').click();
    await page.getByTestId('bill-file-input').setInputFiles({ name: 'tool.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('MZ') });
    await expect(page.locator('.toast').last()).toContainText(/not allowed|type|supported/i);
    await expect(page.getByTestId('bill-file')).toHaveCount(0);
  });

  test('Expenses: choose a whole year, see the yearly summary and the year\'s months', async ({ page }) => {
    const api = await apiFor(page);
    const name = `Year fund ${uid()}`;
    const fund = (await api.post('/expense-funds', { name })).body.fund;
    await api.post('/expenses', { fund_id: fund.id, kind: 'received', date: '2024-02-01', details: 'Top up', amount: 5000 });
    await api.post('/expenses', { fund_id: fund.id, kind: 'expense', date: '2024-02-03', details: 'Tea', amount: 1200, category: 'kitchen' });
    expect((await api.post('/expenses', { fund_id: fund.id, kind: 'expense', date: '2024-05-09', details: 'Paper', amount: 800, category: 'other' })).status).toBe(201);
    await page.goto('/#/expenses');
    await page.getByTestId('xp-fund').selectOption(String(fund.id));
    await page.getByTestId('xp-period').selectOption('year:2024');
    await expect(page.getByTestId('xp-spent')).toContainText('2,000');
    await expect(page.getByTestId('xp-chart-month')).toContainText('Year 2024');
    const years = page.getByTestId('xp-years');
    await expect(years.locator('tr[data-year="2024"]')).toContainText('2,000');
  });
});

test.describe('Backup with files', () => {
  test('admin downloads the database and uploaded files as one .zip', async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: AUTH.admin });
    const page = await ctx.newPage();
    await page.goto('/#/settings');
    const link = page.getByTestId('download-files-backup');
    await expect(link).toBeVisible();
    const res = await page.request.get(await link.getAttribute('href'));
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toContain('zip');
    expect((await res.body()).subarray(0, 2).toString()).toBe('PK');
    await ctx.close();
  });
  test('NEGATIVE: a manager sees no button and is refused', async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: AUTH.manager });
    const page = await ctx.newPage();
    await page.goto('/#/settings');
    await expect(page.getByRole('heading', { name: 'Appearance' })).toBeVisible();
    await expect(page.getByTestId('download-files-backup')).toHaveCount(0);
    expect((await page.request.get('/api/system/backup-with-files')).status()).toBe(403);
    await ctx.close();
  });
});
