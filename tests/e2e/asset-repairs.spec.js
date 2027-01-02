// Scenario group: equipment repairs and warranty filters (Assets).
import { test, expect } from '@playwright/test';
import { AUTH, apiFor, uid, localDate } from './helpers.js';

test.describe('Repairs and warranties (admin)', () => {
  test.use({ storageState: AUTH.admin });

  test('send a laptop for repair, finish the repair with a cost: it is available again and the history shows both steps', async ({ page }) => {
    const api = await apiFor(page);
    const name = `Repair laptop ${uid()}`;
    const a = (await api.post('/assets', { name, category: 'laptop' })).body.asset;
    await page.goto('/#/assets');
    await page.getByTestId('asset-search').fill(name);
    await page.getByTestId('asset-row').filter({ hasText: name }).click();
    await page.getByTestId('asset-repair').click();
    const f = page.getByTestId('asset-maint-form');
    await f.getByLabel('Problem').fill('Screen flickers');
    await f.getByLabel('Estimated cost (Rs)').fill('3000');
    await page.getByTestId('asset-maint-save').click();
    await expect(page.getByTestId('asset-detail')).toContainText('Under repair');
    let d = (await api.get(`/assets/${a.id}`)).body;
    expect(d.asset.status).toBe('repair');
    await page.getByTestId('asset-repair-done').click();
    const c = page.getByTestId('asset-close-form');
    await c.getByLabel('Final cost (Rs)').fill('2500');
    await c.getByLabel('Result').fill('Cable replaced');
    await page.getByTestId('asset-close-save').click();
    await expect(page.getByTestId('asset-detail')).toContainText('Available');
    await page.getByTestId('asset-detail').getByRole('tab', { name: /Repairs/ }).click();
    await expect(page.getByTestId('asset-maintenance')).toContainText('Cable replaced');
    d = (await api.get(`/assets/${a.id}`)).body;
    expect(d.asset.status).toBe('available');
    expect(d.maintenance.every((m) => m.closed_on)).toBe(true);
    const actions = d.history.map((x) => x.action);
    expect(actions).toContain('maintenance_opened');
    expect(actions).toContain('maintenance_closed');
  });

  test('warranty filters: "ends in 30 days" and "expired" show the right equipment', async ({ page }) => {
    const api = await apiFor(page);
    const tag = uid();
    await api.post('/assets', { name: `Soon ${tag}`, category: 'laptop', warranty_until: localDate(10) });
    await api.post('/assets', { name: `Gone ${tag}`, category: 'monitor', warranty_until: localDate(-5) });
    await api.post('/assets', { name: `Later ${tag}`, category: 'monitor', warranty_until: localDate(200) });
    await page.goto('/#/assets');
    await page.getByTestId('asset-status').selectOption('');
    await page.getByTestId('asset-search').fill(tag);
    const rows = page.getByTestId('asset-row');
    await expect(rows).toHaveCount(3);
    await page.getByTestId('asset-warranty').selectOption('expiring');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(`Soon ${tag}`);
    await page.getByTestId('asset-warranty').selectOption('expired');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(`Gone ${tag}`);
  });

  test('NEGATIVE: a repair without a problem is refused, and a finished repair cannot be finished twice', async ({ page }) => {
    const api = await apiFor(page);
    const a = (await api.post('/assets', { name: `Neg repair ${uid()}`, category: 'laptop' })).body.asset;
    const bad = await api.post(`/assets/${a.id}/maintenance`, { description: '' });
    expect(bad.status).toBe(400);
    const ok = await api.post(`/assets/${a.id}/maintenance`, { description: 'Fan noise' });
    expect(ok.status).toBeLessThan(300);
    const job = (await api.get(`/assets/${a.id}`)).body.maintenance[0];
    const close = (body) => api.post(`/asset-maintenance/${job.id}/close`, body);
    expect((await close({ cost: 100, result: 'Cleaned' })).status).toBeLessThan(300);
    expect((await close({ cost: 100, result: 'Again' })).status).toBe(409);
  });
});

test.describe('Repairs (roles)', () => {
  test.use({ storageState: AUTH.member });
  test('NEGATIVE: a member cannot log repairs', async ({ page }) => {
    const api = await apiFor(page);
    expect((await api.post('/assets/1/maintenance', { description: 'x' })).status).toBe(403);
  });
});
