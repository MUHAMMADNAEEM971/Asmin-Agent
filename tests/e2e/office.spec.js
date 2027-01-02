// Scenario group: Office tools (requests, supplies, bills, vendors, announcements) on every device.
import { test, expect } from '@playwright/test';
import { AUTH, apiFor, createUser, login, uid, gotoView, localDate } from './helpers.js';

const asUser = async (browser, state) => {
  const ctx = await browser.newContext({ storageState: state });
  const page = await ctx.newPage();
  return { page, api: await apiFor(page), close: () => ctx.close() };
};
const openTab = async (page, tab) => {
  await gotoView(page, '/office');
  await page.locator(`[data-tab=${tab}]`).click();
  await expect(page.locator(`[data-tab=${tab}]`)).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('[data-view] .spinner')).toHaveCount(0);
};

test.describe('Office requests', () => {
  test('an employee reports a problem; a manager starts and closes it; the employee sees it done', async ({ page, browser }) => {
    const id = uid();
    await page.context().clearCookies();
    const admin = await asUser(browser, AUTH.admin);
    const emp = await createUser(admin.api, { role: 'member' });
    await admin.close();
    await login(page, emp.email, emp.password);
    await gotoView(page, '/office');
    await expect(page.locator('[data-tab]')).toHaveCount(1); // employees only see Requests
    await page.getByTestId('req-new').click();
    const form = page.getByTestId('req-editor-form');
    await form.getByLabel('What is wrong or what do you need?').fill(`AC not cooling ${id}`);
    await form.getByLabel('Type', { exact: true }).selectOption('maintenance');
    await form.getByLabel('Priority').selectOption('high');
    await form.getByLabel('Where').fill('Room 4');
    await page.getByTestId('req-editor-save').click();
    await expect(page.getByTestId('req-row').filter({ hasText: id })).toContainText('Open');

    const mgr = await asUser(browser, AUTH.manager);
    await openTab(mgr.page, 'requests');
    await mgr.page.getByLabel('Search requests').fill(id);
    await mgr.page.getByTestId('req-row').filter({ hasText: id }).click();
    const detail = mgr.page.getByTestId('req-detail');
    await detail.getByTestId('req-start').click();
    await expect(detail).toContainText('In progress');
    await detail.getByTestId('req-comment').fill('Technician booked for 3 pm');
    await detail.getByRole('button', { name: 'Post' }).click();
    await expect(detail.getByTestId('req-history')).toContainText('Technician booked');
    await detail.getByTestId('req-done').click();
    await mgr.page.getByTestId('req-finish-form').getByLabel('What was done?').fill('Gas refilled');
    await mgr.page.getByTestId('req-finish-form').getByLabel('Actual cost, Rs (optional)').fill('4500');
    await mgr.page.getByTestId('req-finish-save').click();
    await expect(detail).toContainText('Rs 4,500');
    await expect(detail).toContainText('Gas refilled');
    await mgr.close();

    await page.reload();
    await expect(page.locator('[data-view] .spinner')).toHaveCount(0);
    await page.getByTestId('req-status').selectOption('done');
    await page.getByTestId('req-row').filter({ hasText: id }).click();
    await expect(page.getByTestId('req-detail')).toContainText('Technician booked');
    await expect(page.getByTestId('req-detail')).toContainText('Done');
    await expect(page.getByTestId('req-detail').getByTestId('req-done')).toHaveCount(0); // the reporter cannot handle it
  });

  test('NEGATIVE: an empty request is refused with a message, and people cannot open others\' requests or stock', async ({ browser }) => {
    const mem = await asUser(browser, AUTH.member);
    await gotoView(mem.page, '/office');
    await mem.page.getByTestId('req-new').click();
    await mem.page.getByTestId('req-editor-save').click();
    const title = mem.page.getByTestId('req-editor-form').getByLabel('What is wrong or what do you need?');
    await expect(title).toHaveAttribute('aria-invalid', 'true');
    await expect(mem.page.getByTestId('req-editor-form')).toContainText('Say in a few words');
    const admin = await asUser(browser, AUTH.admin);
    const theirs = (await admin.api.post('/office/requests', { kind: 'it', title: `Private ${uid()}` })).body.request;
    await admin.close();
    expect((await mem.api.get(`/office/requests/${theirs.id}`)).status).toBe(403);
    expect((await mem.api.get('/supplies')).status).toBe(403);
    expect((await mem.api.get('/vendors')).status).toBe(403);
    expect((await mem.api.post('/announcements', { title: 'x' })).status).toBe(403);
    await mem.close();
  });
});

test.describe('Supplies, bills, vendors and notices (admin)', () => {
  test.use({ storageState: AUTH.admin });

  test('add a supply, receive stock, see it flagged low after issuing; issuing more than in stock is refused', async ({ page }) => {
    const id = uid();
    await openTab(page, 'supplies');
    await page.getByTestId('sup-add').click();
    const f = page.getByTestId('sup-editor-form');
    await f.getByLabel('Item').fill(`Toner ${id}`);
    await f.getByLabel('In stock now').fill('2');
    await f.getByLabel('Reorder when at or below').fill('3');
    await page.getByTestId('sup-editor-save').click();
    await page.getByLabel('Search supplies').fill(id);
    const row = page.getByTestId('sup-row').filter({ hasText: id });
    await expect(row).toContainText('low');
    await row.click();
    const d = page.getByTestId('sup-detail');
    await d.getByTestId('sup-in').click();
    await page.getByTestId('sup-move-in-form').getByLabel(/How many/).fill('10');
    await page.getByTestId('sup-move-in-save').click();
    await expect(d.getByTestId('sup-qty')).toHaveText('12 pcs in stock');
    // NEGATIVE: more than in stock.
    await d.getByTestId('sup-out').click();
    const out = page.getByTestId('sup-move-out-form');
    await out.getByLabel(/How many/).fill('50');
    await out.getByLabel('Given to (person or department)').fill('Accounts');
    await page.getByTestId('sup-move-out-save').click();
    await expect(out).toContainText('Only 12 pcs in stock');
    await out.getByLabel(/How many/).fill('10');
    await page.getByTestId('sup-move-out-save').click();
    await expect(d.getByTestId('sup-qty')).toHaveText('2 pcs in stock');
    await expect(d.getByTestId('sup-history')).toContainText('to Accounts');
  });

  test('add an overdue bill and mark it paid; a zero amount is refused', async ({ page }) => {
    const ref = `ACC-${uid()}`;
    await openTab(page, 'bills');
    await page.getByTestId('bill-add').click();
    const f = page.getByTestId('bill-editor-form');
    await f.getByLabel('Type', { exact: true }).selectOption('water');
    await f.getByLabel('Amount, Rs').fill('0');
    await f.getByLabel('Due date').fill(localDate(-3));
    await f.getByLabel('Account / reference no.').fill(ref);
    await page.getByTestId('bill-editor-save').click();
    await expect(f.getByLabel('Amount, Rs')).toHaveAttribute('aria-invalid', 'true');
    await f.getByLabel('Amount, Rs').fill('2,750');
    await page.getByTestId('bill-editor-save').click();
    const row = page.getByTestId('bill-row').filter({ hasText: ref });
    await expect(row).toContainText('Overdue');
    await expect(row).toContainText('Rs 2,750');
    await row.getByTestId('bill-pay').click();
    await page.getByTestId('bill-pay-form').getByLabel('How').fill('Bank transfer');
    await page.getByTestId('bill-pay-save').click();
    await expect(row).toContainText('Paid');
  });

  test('add a vendor; the same name again is refused', async ({ page }) => {
    const name = `Net Co ${uid()}`;
    await openTab(page, 'vendors');
    for (let i = 0; i < 2; i++) {
      await page.getByTestId('vendor-add').click();
      const f = page.getByTestId('vendor-editor-form');
      await f.getByLabel('Name').fill(name);
      await f.getByLabel('Phone').fill('0300 0000000');
      await page.getByTestId('vendor-editor-save').click();
    }
    await expect(page.getByTestId('vendor-editor-form')).toContainText('already in your vendors');
    await page.keyboard.press('Escape');
    await page.getByLabel('Search vendors').fill(name);
    await expect(page.getByTestId('vendor-row')).toHaveCount(1);
  });

  test('post an announcement; an employee sees it on Home and can dismiss it for good', async ({ page, browser }) => {
    const title = `Closed Friday ${uid()}`;
    await openTab(page, 'announcements');
    await page.getByTestId('ann-add').click();
    await page.getByTestId('ann-editor-form').getByLabel('Title').fill(title);
    await page.getByTestId('ann-editor-form').getByLabel('Message').fill('Public holiday.');
    await page.getByTestId('ann-editor-save').click();
    await expect(page.getByTestId('ann-list')).toContainText(title);

    const admin = await asUser(browser, AUTH.admin);
    const emp = await createUser(admin.api, { role: 'member' });
    await admin.close();
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const p = await ctx.newPage();
    await login(p, emp.email, emp.password);
    const notice = p.getByTestId('announcement').filter({ hasText: title });
    await expect(notice).toContainText('Public holiday.');
    await notice.getByTestId('announcement-dismiss').click();
    await expect(notice).toHaveCount(0);
    await p.reload();
    await expect(p.locator('[data-view="home"]')).toBeVisible();
    await expect(p.locator('[data-view] .spinner')).toHaveCount(0);
    await expect(p.getByTestId('announcement').filter({ hasText: title })).toHaveCount(0);
    await ctx.close();
  });
});
