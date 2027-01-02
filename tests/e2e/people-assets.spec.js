// Scenario group: Employees and IT assets, through the UI on every device.
import { test, expect } from '@playwright/test';
import { AUTH, ANON, apiFor, createUser, login, uid, gotoView, isMobile } from './helpers.js';

async function adminApi(browser) {
  const ctx = await browser.newContext({ storageState: AUTH.admin });
  const api = await apiFor(await ctx.newPage());
  return { api, close: () => ctx.close() };
}
const dialog = (page, label) => page.locator(`.modal[data-modal="${label}"]`);

test.describe('Employees and assets (admin)', () => {
  test.use({ storageState: AUTH.admin });

  test('add an employee with the form, tick onboarding, then hand over, transfer and return an asset', async ({ page, browser }) => {
    const id = uid();
    const a = await adminApi(browser);
    const other = (await a.api.post('/employees', { name: `Receiver ${id}`, department: 'IT' })).body.employee;
    await a.close();

    await gotoView(page, '/employees');
    await page.getByTestId('emp-add').click();
    const form = page.getByTestId('emp-editor-form');
    await form.getByLabel('Full name').fill(`Hina ${id}`);
    await form.getByLabel('Employee ID').fill(`T-${id}`);
    await form.getByLabel('Department').fill('Finance');
    await form.getByLabel('Joining date').fill('2026-03-01');
    await page.getByTestId('emp-editor-save').click();
    const detail = page.getByTestId('emp-detail');
    await expect(detail).toContainText(`T-${id}`.toUpperCase());
    await detail.locator('[data-tab=checklist]').click();
    await detail.locator('[data-step="Offer letter signed"]').check();
    await expect(detail.locator('[data-tab=checklist]')).toHaveText('Checklists (5 open)');
    await page.keyboard.press('Escape');
    await expect(detail).toBeHidden();
    await page.getByTestId('emp-search').fill(id);
    await expect(page.getByTestId('emp-row')).toHaveCount(2);

    // Asset: add with the form, hand over to Hina.
    await gotoView(page, '/assets');
    await page.getByTestId('asset-add').click();
    const af = page.getByTestId('asset-editor-form');
    await af.getByLabel('Name').fill(`Laptop ${id}`);
    await af.getByLabel('Category').selectOption('laptop');
    await af.getByLabel('Asset ID').fill(`QA-${id}`);
    await af.getByLabel('Serial number').fill(`SN-${id}`);
    await af.getByLabel('Warranty until').fill('2030-01-01');
    await page.getByTestId('asset-editor-save').click();
    const ad = page.getByTestId('asset-detail');
    await expect(ad).toContainText('Available');
    await ad.getByTestId('asset-assign').click();
    await page.getByTestId('asset-assign-form').getByLabel('To').selectOption({ label: `Hina ${id} (T-${id.toUpperCase()}) · Finance` });
    await page.getByTestId('asset-assign-save').click();
    await expect(ad).toContainText(`with Hina ${id}`);
    await ad.getByTestId('asset-transfer').click();
    await page.getByTestId('asset-transfer-form').getByLabel('To').selectOption(String(other.id));
    await page.getByTestId('asset-transfer-save').click();
    await expect(ad).toContainText(`with Receiver ${id}`);
    await ad.getByTestId('asset-return').click();
    await page.getByTestId('asset-return-form').getByLabel('After the return').selectOption('repair');
    await page.getByTestId('asset-return-form').getByLabel('Repair note (if it goes for repair)').fill('Screen flicker');
    await page.getByTestId('asset-return-save').click();
    await expect(ad.locator('.rec-head')).toContainText('Under repair');
    await ad.locator('[data-tab=assignments]').click();
    await expect(ad.getByTestId('asset-assignments').locator('li')).toHaveCount(2);
    await ad.locator('[data-tab=history]').click();
    await expect(ad.getByTestId('asset-history')).toContainText('Transferred');
    await page.keyboard.press('Escape');
    await page.getByTestId('asset-status').selectOption('repair');
    await page.getByTestId('asset-search').fill(id);
    await expect(page.getByTestId('asset-row').filter({ hasText: `Laptop ${id}` })).toHaveCount(1);
  });

  test('NEGATIVE: duplicate asset ID and serial show on the field; an asset with someone cannot be removed', async ({ page, browser }) => {
    const id = uid();
    const a = await adminApi(browser);
    const e = (await a.api.post('/employees', { name: `Holder ${id}` })).body.employee;
    const first = (await a.api.post('/assets', { name: `Phone ${id}`, category: 'phone', asset_tag: `DUP-${id}`, serial_number: `IMEI-${id}`, employee_id: e.id })).body.asset;
    await a.close();
    await gotoView(page, '/assets');
    await page.getByTestId('asset-add').click();
    const af = page.getByTestId('asset-editor-form');
    await af.getByLabel('Name').fill(`Copy ${id}`);
    await af.getByLabel('Category').selectOption('phone');
    await af.getByLabel('Asset ID').fill(`dup-${id}`);
    await page.getByTestId('asset-editor-save').click();
    await expect(af.locator('.field-error')).toContainText('already used');
    await af.getByLabel('Asset ID').fill('');
    await af.getByLabel('Serial number').fill(`imei-${id}`);
    await page.getByTestId('asset-editor-save').click();
    await expect(af.locator('.field-error')).toContainText('already recorded');
    await af.getByRole('button', { name: 'Cancel' }).click();
    await page.getByTestId('asset-search').fill(id);
    await page.getByTestId('asset-row').filter({ hasText: `Phone ${id}` }).click();
    await page.getByTestId('asset-more').click();
    await expect(page.getByRole('menuitem', { name: 'Remove' })).toHaveCount(0);
    expect(first.status).toBe('assigned');
  });

  test('the ⋯ menu inside an asset opens above the window, and Edit details opens the edit form and saves', async ({ page }) => {
    const id = uid();
    const api = await apiFor(page);
    await api.post('/assets', { name: `Desk PC ${id}`, category: 'desktop', asset_tag: `ED-${id}`, brand: 'dell' });
    await gotoView(page, '/assets');
    await page.getByTestId('asset-search').fill(id);
    await page.getByTestId('asset-row').filter({ hasText: `ED-${id}`.toUpperCase() }).click();
    await page.getByTestId('asset-more').click();
    const edit = page.getByRole('menuitem', { name: 'Edit details' });
    await edit.click(); // a real click: fails if the menu is hidden behind the window
    const ed = dialog(page, 'asset-editor');
    await expect(ed).toBeVisible();
    await expect(ed.getByLabel('Brand')).toHaveValue('dell');
    await ed.getByLabel('Brand').fill('Dell');
    await page.getByTestId('asset-editor-save').click();
    await expect(ed).toHaveCount(0);
    await expect(page.locator('.modal').last()).toContainText('Dell');
    const list = (await api.get(`/assets?q=${id}`)).body;
    expect((list.assets ?? list)[0].brand).toBe('Dell');
  });

  test('NEGATIVE: cancelling the edit form changes nothing, and Escape closes the ⋯ menu', async ({ page }) => {
    const id = uid();
    const api = await apiFor(page);
    await api.post('/assets', { name: `Laptop ${id}`, category: 'laptop', asset_tag: `NC-${id}`, brand: 'hp' });
    await gotoView(page, '/assets');
    await page.getByTestId('asset-search').fill(id);
    await page.getByTestId('asset-row').filter({ hasText: `NC-${id}`.toUpperCase() }).click();
    await page.getByTestId('asset-more').click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menuitem', { name: 'Edit details' })).toHaveCount(0);
    await page.getByTestId('asset-more').click();
    await page.getByRole('menuitem', { name: 'Edit details' }).click();
    const ed = dialog(page, 'asset-editor');
    await ed.getByLabel('Brand').fill('Changed');
    await ed.getByRole('button', { name: 'Cancel' }).click();
    await expect(ed).toHaveCount(0);
    const list = (await api.get(`/assets?q=${id}`)).body;
    expect((list.assets ?? list)[0].brand).toBe('hp');
  });

  test('Edit details: change who has the asset (to another person, then back into stock); history records each move', async ({ page }) => {
    const id = uid();
    const api = await apiFor(page);
    const ali = (await api.post('/employees', { name: `Ali ${id}`, department: 'IT' })).body.employee;
    const bina = (await api.post('/employees', { name: `Bina ${id}`, department: 'IT' })).body.employee;
    const asset = (await api.post('/assets', { name: `PC ${id}`, category: 'desktop', asset_tag: `MV-${id}`, employee_id: ali.id })).body.asset;
    await gotoView(page, '/assets');
    await page.getByTestId('asset-search').fill(id);
    await page.getByTestId('asset-row').filter({ hasText: `MV-${id}`.toUpperCase() }).click();
    await expect(page.getByTestId('asset-transfer')).toHaveText('Give to someone else');
    await page.getByTestId('asset-more').click();
    await page.getByRole('menuitem', { name: 'Edit details' }).click();
    const ed = dialog(page, 'asset-editor');
    await expect(ed.getByLabel('With')).toHaveValue(String(ali.id));
    await ed.getByLabel('With').selectOption(String(bina.id));
    await page.getByTestId('asset-editor-save').click();
    await expect(page.locator('.toast').filter({ hasText: `Now with Bina ${id}` })).toBeVisible();
    let det = (await api.get(`/assets/${asset.id}`)).body;
    expect(det.asset).toMatchObject({ status: 'assigned', employee_id: bina.id });
    expect(det.history.map((x) => x.action)).toContain('transferred');
    await page.getByTestId('asset-more').click();
    await page.getByRole('menuitem', { name: 'Edit details' }).click();
    await dialog(page, 'asset-editor').getByLabel('With').selectOption('');
    await page.getByTestId('asset-editor-save').click();
    await expect(page.locator('.toast').filter({ hasText: 'Back in stock' })).toBeVisible();
    det = (await api.get(`/assets/${asset.id}`)).body;
    expect(det.asset.status).toBe('available');
    expect(det.asset.employee_id).toBeNull();
    expect(det.assignments.every((g) => g.returned_on)).toBe(true);
  });

  test('NEGATIVE: editing without changing the person makes no handover; an asset under repair has no "With" field', async ({ page }) => {
    const id = uid();
    const api = await apiFor(page);
    const ali = (await api.post('/employees', { name: `Ali ${id}` })).body.employee;
    const held = (await api.post('/assets', { name: `Laptop ${id}`, category: 'laptop', asset_tag: `KP-${id}`, employee_id: ali.id })).body.asset;
    const broken = (await api.post('/assets', { name: `Printer ${id}`, category: 'printer', asset_tag: `RP-${id}` })).body.asset;
    await api.post(`/assets/${broken.id}/maintenance`, { kind: 'repair', description: 'Paper jam' });
    await gotoView(page, '/assets');
    await page.getByTestId('asset-search').fill(id);
    await page.getByTestId('asset-row').filter({ hasText: `KP-${id}`.toUpperCase() }).click();
    await page.getByTestId('asset-more').click();
    await page.getByRole('menuitem', { name: 'Edit details' }).click();
    await dialog(page, 'asset-editor').getByLabel('Model').fill('T14');
    await page.getByTestId('asset-editor-save').click();
    await expect(dialog(page, 'asset-editor')).toHaveCount(0);
    const det = (await api.get(`/assets/${held.id}`)).body;
    expect(det.asset).toMatchObject({ model: 'T14', employee_id: ali.id });
    expect(det.assignments).toHaveLength(1);
    await page.keyboard.press('Escape');
    expect((await api.get(`/assets/${broken.id}`)).body.asset.status).toBe('repair');
    await page.getByTestId('asset-status').selectOption('');
    await page.getByTestId('asset-row').filter({ hasText: `RP-${id}`.toUpperCase() }).click();
    await page.getByTestId('asset-more').click();
    await page.getByRole('menuitem', { name: 'Edit details' }).click();
    await expect(dialog(page, 'asset-editor').getByLabel('Model')).toBeVisible();
    await expect(dialog(page, 'asset-editor').getByLabel('With')).toHaveCount(0);
  });

  test('reports open and the export gives an Excel file; the page fits the screen', async ({ page }) => {
    await gotoView(page, '/assets');
    await page.getByTestId('asset-reports').click();
    await page.getByRole('menuitem', { name: 'Assets by employee' }).click();
    await expect(dialog(page, 'asset-report')).toBeVisible();
    const href = await page.request.get('/api/assets/export?report=inventory&format=xlsx');
    expect(href.status()).toBe(200);
    expect((await href.body()).subarray(0, 2).toString()).toBe('PK');
    await page.keyboard.press('Escape');
    for (const p of ['/assets', '/employees']) {
      await gotoView(page, p);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
    }
    if (isMobile(page)) {
      await page.locator('.bottomnav').getByRole('button', { name: 'More pages' }).click();
      await expect(page.getByRole('dialog', { name: 'More pages' }).getByRole('link', { name: 'Assets' })).toBeVisible();
    } else {
      await expect(page.locator('.sidebar').getByRole('link', { name: 'Employees' })).toBeVisible();
    }
  });
});

test.describe('Employees and assets (roles)', () => {
  test.use(ANON);

  test('manager sees both pages but cannot add; NEGATIVE: a member gets no page and no data', async ({ page, browser }) => {
    const a = await adminApi(browser);
    const mgr = await createUser(a.api, { role: 'manager' });
    const mem = await createUser(a.api, { role: 'member' });
    await a.close();
    await login(page, mgr.email, mgr.password);
    await expect(page.locator('[data-view="home"]')).toBeVisible();
    await gotoView(page, '/assets');
    await expect(page.getByTestId('asset-add')).toHaveCount(0);
    await gotoView(page, '/employees');
    await expect(page.getByTestId('emp-add')).toHaveCount(0);

    await page.context().clearCookies();
    await login(page, mem.email, mem.password);
    await expect(page.locator('[data-view="home"]')).toBeVisible();
    await page.goto('/#/assets');
    await expect(page.getByText('Managers and admins only')).toBeVisible();
    expect((await page.request.get('/api/assets')).status()).toBe(403);
    expect((await page.request.get('/api/employees')).status()).toBe(403);
  });
});

test.describe('My equipment on Home', () => {
  test.use(ANON);

  test('a linked member sees the equipment they hold and can open it; NEGATIVE: someone with nothing sees no card', async ({ page, browser }) => {
    const id = uid();
    const a = await adminApi(browser);
    const mem = await createUser(a.api, { role: 'member' });
    const other = await createUser(a.api, { role: 'member' });
    const e = (await a.api.post('/employees', { name: `Linked ${id}`, user_id: mem.id })).body.employee;
    await a.api.post('/assets', { name: `Headset ${id}`, category: 'accessory', asset_tag: `MY-${id}`, serial_number: `HS-${id}`, employee_id: e.id });
    await a.close();
    await login(page, mem.email, mem.password);
    const card = page.getByTestId('my-equipment');
    await expect(card).toContainText(`Headset ${id}`);
    await card.getByRole('button', { name: new RegExp(`Headset ${id}`) }).click();
    const ad = page.getByTestId('asset-detail');
    await expect(ad).toContainText(`HS-${id}`);
    await expect(ad.getByTestId('asset-transfer')).toHaveCount(0);
    await page.keyboard.press('Escape');

    await page.context().clearCookies();
    await login(page, other.email, other.password);
    await expect(page.locator('[data-view="home"] .home-stats')).toBeVisible();
    await expect(page.getByTestId('my-equipment')).toHaveCount(0);
  });
});
