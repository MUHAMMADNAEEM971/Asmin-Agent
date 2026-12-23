// Scenario group: expenses / petty cash (positive and negative).
// Every test makes its own fund and unique details, so parallel runs never see each other's money.
import { test, expect } from '@playwright/test';
import { AUTH, apiFor, uid, localDate } from './helpers.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const money = (n) => `Rs ${n.toLocaleString('en-US')}`;

async function newFund(api, label = 'Fund') {
  const r = await api.post('/expense-funds', { name: `${label} ${uid()}` });
  expect(r.status).toBe(201);
  return r.body.fund;
}
async function openFund(page, fund) {
  await page.goto('/#/expenses');
  await expect(page.getByTestId('xp-fund')).toBeVisible();
  await page.getByTestId('xp-fund').selectOption(String(fund.id));
  await expect(page.locator('[data-view] .spinner')).toHaveCount(0);
}
const editor = (page) => page.locator('[data-modal="expense-editor"]');

test.describe('Expenses', () => {
  test.use({ storageState: AUTH.manager });

  test('manager records cash received and an expense, sees the balance, edits, removes and undoes', async ({ page }) => {
    const api = await apiFor(page);
    const fund = await newFund(api);
    const id = uid();
    await openFund(page, fund);

    await page.getByTestId('xp-add-received').click();
    await editor(page).getByLabel('Amount (Rs)').fill('5000');
    await editor(page).getByLabel('Details').fill(`Cash from owner ${id}`);
    await editor(page).getByTestId('xp-save').click();
    await expect(page.locator('.toast').filter({ hasText: 'Cash received added' })).toBeVisible();

    await page.getByTestId('xp-add').click();
    await editor(page).getByLabel('Amount (Rs)').fill('1250');
    await editor(page).getByLabel('Details').fill(`Printer toner ${id}`);
    await editor(page).getByLabel('Category').selectOption('equipment');
    await editor(page).getByLabel('Quantity').fill('2');
    await editor(page).getByTestId('xp-save').click();
    await expect(editor(page)).toBeHidden();

    await expect(page.getByTestId('xp-balance-now').locator('.num')).toHaveText(money(3750));
    await expect(page.getByTestId('xp-spent').locator('.num')).toHaveText(money(1250));
    const toner = page.locator('.xp-row').filter({ hasText: `Printer toner ${id}` });
    await expect(toner).toContainText('Furniture & equipment');
    await expect(toner).toContainText(`Balance ${money(3750)}`);
    await expect(page.getByTestId('xp-chart-category').locator('svg .mark-1').first()).toBeAttached();

    // Edit: the change is saved with the version it started from, and kept in history.
    await toner.click();
    await editor(page).getByLabel('Amount (Rs)').fill('1500');
    await editor(page).getByTestId('xp-save').click();
    await expect(page.getByTestId('xp-balance-now').locator('.num')).toHaveText(money(3500));
    await toner.click();
    await editor(page).getByTestId('xp-history').locator('summary').click();
    await expect(editor(page).getByTestId('xp-history')).toContainText(`amount ${money(1250)} → ${money(1500)}`);

    // Remove, then Undo: nothing is lost.
    await editor(page).getByTestId('xp-delete').click();
    await expect(toner).toHaveCount(0);
    await expect(page.getByTestId('xp-balance-now').locator('.num')).toHaveText(money(5000));
    await page.locator('.toast').filter({ hasText: 'Removed' }).getByRole('button', { name: 'Undo' }).click();
    await expect(toner).toBeVisible();
    await expect(page.getByTestId('xp-balance-now').locator('.num')).toHaveText(money(3500));
  });

  test('NEGATIVE: the form refuses a missing amount and details; a stale edit is refused; a negative balance is flagged', async ({ page }) => {
    const api = await apiFor(page);
    const fund = await newFund(api);
    await openFund(page, fund);
    await page.getByTestId('xp-add').click();
    await editor(page).getByTestId('xp-save').click();
    await expect(editor(page).locator('.field-error')).toHaveCount(2);
    await expect(editor(page)).toContainText('Enter an amount above 0.');
    await expect(editor(page)).toContainText('Write what the money was for.');
    await editor(page).getByRole('button', { name: 'Cancel' }).click();

    const made = await api.post('/expenses', { fund_id: fund.id, kind: 'expense', date: localDate(0), details: `Milk ${uid()}`, amount: 900 });
    expect(made.status).toBe(201);
    const e = made.body.entry;
    expect((await api.patch(`/expenses/${e.id}`, { version: e.version, amount: 950 })).status).toBe(200);
    const stale = await api.patch(`/expenses/${e.id}`, { version: e.version, amount: 1 });
    expect(stale.status).toBe(409);
    expect((await api.get(`/expenses/${e.id}`)).body.entry.amount).toBe(950);
    expect((await api.post('/expenses', { fund_id: fund.id, kind: 'expense', date: localDate(0), details: 'x', amount: -5 })).status).toBe(400);

    await page.reload();
    await expect(page.getByTestId('xp-balance-now')).toContainText('Overspent');
    await expect(page.getByTestId('xp-balance-now').locator('.num')).toHaveText(`−${money(950)}`);
  });

  test('imports a cash-book file with a balance check; importing it again adds nothing', async ({ page }) => {
    const api = await apiFor(page);
    const fund = await newFund(api, 'Import fund');
    const id = uid();
    const csv = [
      'Date,Details,Quantity,Expense,Cash Received,Balance',
      `01/12/2026,Received ${id},,,20000,20000`,
      `02/12/2026,Internet bill ${id},,15000,,5000`,
      `03/12/2026,Milk ${id},2,3000,,2000`,
      ',Total,,18000,20000,',
    ].join('\n');
    const file = { name: `petty-${id}.csv`, mimeType: 'text/csv', buffer: Buffer.from(csv) };
    await page.goto('/#/expenses');

    for (const round of [1, 2]) {
      await page.getByTestId('xp-import').click();
      const dlg = page.locator('[data-modal="xp-import"]');
      await dlg.getByTestId('xp-import-file').setInputFiles(file);
      await expect(dlg.getByTestId('xp-import-table')).toContainText('Balance matches your sheet: Rs 2,000');
      await dlg.getByTestId('xp-import-fund').selectOption(fund.name);
      if (round === 1) {
        await expect(dlg.getByTestId('xp-import-summary')).toContainText('3 entries will be added');
        await expect(dlg.getByTestId('xp-import-table')).toContainText('1 row(s) not imported');
        await dlg.getByTestId('xp-import-go').click();
        await expect(page.locator('.toast').filter({ hasText: 'Imported 3 entries' })).toBeVisible();
      } else {
        // NEGATIVE: the same file again finds every row already in Opsly.
        await expect(dlg.getByTestId('xp-import-table')).toContainText('3 already in Opsly');
        await expect(dlg.getByTestId('xp-import-go')).toBeDisabled();
        await dlg.getByRole('button', { name: 'Cancel' }).click();
      }
    }
    const list = await api.get(`/expenses?fund=${fund.id}`);
    expect(list.body.totals.count).toBe(3);
    expect(list.body.funds.find((x) => x.id === fund.id).balance).toBe(2000);
    expect(list.body.entries.find((x) => x.details === `Internet bill ${id}`).category).toBe('internet');
  });

  test('NEGATIVE: a file without expense headings is refused with a clear message', async ({ page }) => {
    await page.goto('/#/expenses');
    await page.getByTestId('xp-import').click();
    const dlg = page.locator('[data-modal="xp-import"]');
    await dlg.getByTestId('xp-import-file').setInputFiles({ name: 'list.csv', mimeType: 'text/csv', buffer: Buffer.from('Item,Qty\nMilk,2\n') });
    await expect(dlg.getByRole('alert')).toContainText('No expense table found');
    await expect(dlg.getByTestId('xp-import-go')).toBeDisabled();
  });

  test('receipts: a photo is attached; a file that only pretends to be an image is refused', async ({ page }) => {
    const api = await apiFor(page);
    const fund = await newFund(api);
    const details = `Router ${uid()}`;
    expect((await api.post('/expenses', { fund_id: fund.id, kind: 'expense', date: localDate(0), details, amount: 7000, category: 'equipment' })).status).toBe(201);
    await openFund(page, fund);
    await page.locator('.xp-row').filter({ hasText: details }).click();
    const input = editor(page).getByTestId('xp-receipt-input');
    await input.setInputFiles({ name: 'bill.png', mimeType: 'image/png', buffer: PNG });
    await expect(editor(page).getByTestId('xp-receipts')).toContainText('bill.png');
    await input.setInputFiles({ name: 'fake.png', mimeType: 'image/png', buffer: Buffer.from('<script>alert(1)</script>') });
    await expect(page.locator('.toast.error')).toContainText('does not look like');
    await expect(editor(page).getByTestId('xp-receipts')).not.toContainText('fake.png');
  });

  test('exports Excel, CSV and PDF with a running balance', async ({ page }) => {
    const api = await apiFor(page);
    const fund = await newFund(api);
    await api.post('/expenses', { fund_id: fund.id, kind: 'received', date: localDate(0), details: 'Top up', amount: 1000 });
    await api.post('/expenses', { fund_id: fund.id, kind: 'expense', date: localDate(0), details: 'Tea, sugar', amount: 400, category: 'kitchen' });
    const csv = await (await page.request.get(`/api/expenses/export?format=csv&fund=${fund.id}`)).text();
    expect(csv).toContain('"Date","Fund","Type","Details","Category","Quantity","Spent","Received","Balance"');
    expect(csv).toContain('"Tea, sugar","Kitchen & grocery","",400,"",600');
    await openFund(page, fund);
    await page.getByTestId('xp-export').click();
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: 'Download Excel' }).click()]);
    expect(dl.suggestedFilename()).toMatch(/^opsly-expenses-.*\.xlsx$/);
    await page.getByTestId('xp-export').click();
    const [pdf] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: 'Download PDF' }).click()]);
    expect(pdf.suggestedFilename()).toMatch(/^opsly-expenses-.*\.pdf$/);
    const res = await page.request.get(`/api/expenses/export?format=pdf&fund=${fund.id}`);
    expect(res.headers()['content-type']).toBe('application/pdf');
    expect((await res.body()).subarray(0, 5).toString()).toBe('%PDF-');
  });

  test('NEGATIVE: export refuses an unknown format, dates the wrong way round and a missing fund', async ({ page }) => {
    const api = await apiFor(page);
    expect((await api.get('/expenses/export?format=docx')).status).toBe(400);
    expect((await api.get('/expenses/export?format=pdf&from=2026-12-10&to=2026-12-01')).status).toBe(400);
    expect((await api.get('/expenses/export?format=pdf&fund=999999')).status).toBe(404);
  });
});

test.describe('Expenses access', () => {
  test.use({ storageState: AUTH.member });

  test('NEGATIVE: members cannot see or use expenses', async ({ page }) => {
    await page.goto('/#/home');
    await expect(page.locator('[data-view="home"]')).toBeVisible();
    await expect(page.locator('.sidebar, .bottomnav').getByRole('link', { name: 'Expenses' })).toHaveCount(0);
    await page.goto('/#/expenses');
    await expect(page.getByText('Managers and admins only')).toBeVisible();
    const api = await apiFor(page);
    expect((await api.get('/expenses')).status).toBe(403);
    expect((await api.post('/expense-funds', { name: 'Sneaky' })).status).toBe(403);
  });
});
