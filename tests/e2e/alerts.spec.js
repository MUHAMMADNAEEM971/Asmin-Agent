// Scenario group: bell alerts for low stock, bills due and warranties ending.
import { test, expect } from '@playwright/test';
import { AUTH, apiFor, uid, localDate } from './helpers.js';

test.describe('Bell alerts', () => {
  test.use({ storageState: AUTH.admin });

  test('a supply that runs low shows in the bell at once, and the alert opens the Supplies list', async ({ page }) => {
    const api = await apiFor(page);
    const name = `Toner ${uid()}`;
    const r = await api.post('/supplies', { name, quantity: 4, reorder_level: 3 });
    expect(r.status).toBe(201);
    expect((await api.post(`/supplies/${r.body.item.id}/movements`, { kind: 'out', qty: 2, issued_to: 'Front desk' })).status).toBe(201);
    await page.goto('/#/home');
    await page.getByTestId('bell').click();
    const item = page.getByTestId('notif-panel').getByText(new RegExp(`Low stock: ${name}|supplies are low: .*(${name}|more)`)).first();
    await expect(item).toBeVisible();
    await item.click();
    await expect(page).toHaveURL(/#\/office/);
    await expect(page.locator('[data-tab=supplies]')).toHaveAttribute('aria-selected', 'true');
  });

  test('a bill due in two days and a warranty ending soon are announced', async ({ page }) => {
    const api = await apiFor(page);
    const amount = 1000 + Math.floor(Math.random() * 8000);
    expect((await api.post('/bills', { kind: 'internet', amount, due_date: localDate(2) })).status).toBe(201);
    const tag = `W-${uid()}`;
    expect((await api.post('/assets', { asset_tag: tag, name: 'Alert laptop', category: 'laptop', warranty_until: localDate(5) })).status).toBe(201);
    // The bill alert is sent when the bill is saved; the warranty with the next check (run it through the settings save).
    const cur = (await api.get('/alerts/settings')).body;
    expect((await api.put('/alerts/settings', { warranty: cur.warranty })).status).toBe(200);
    const bell = JSON.stringify((await api.get('/notifications')).body.items.map((n) => n.message));
    // Alerts found in the same check are grouped ("3 bills need paying: …, +1 more") when other tests add some at once.
    expect(bell).toMatch(new RegExp(`Internet bill Rs ${amount.toLocaleString('en-US')} due in 2 days|bills need paying: .*more`));
    expect(bell).toMatch(new RegExp(`${tag} Alert laptop ends in 5 days|${tag} ends in 5 days|warranties need attention: .*more`, 'i'));
  });

  test('admins see the switches in Settings', async ({ page }) => {
    await page.goto('/#/settings');
    const sec = page.getByTestId('alerts-section');
    await expect(sec).toContainText('Bell alerts');
    for (const k of ['warranty', 'stock', 'bills']) await expect(sec.getByTestId(`alert-${k}`)).toBeEnabled();
  });
});

test.describe('Bell alerts (other roles)', () => {
  test('NEGATIVE: managers see the switches but cannot change them; members see no section and are refused', async ({ browser }) => {
    const mgr = await browser.newContext({ storageState: AUTH.manager });
    const page = await mgr.newPage();
    await page.goto('/#/settings');
    const sec = page.getByTestId('alerts-section');
    await expect(sec).toContainText('Only an admin can change these.');
    await expect(sec.getByTestId('alert-stock')).toBeDisabled();
    expect((await (await apiFor(page)).put('/alerts/settings', { stock: false })).status).toBe(403);
    await mgr.close();

    const mem = await browser.newContext({ storageState: AUTH.member });
    const mp = await mem.newPage();
    await mp.goto('/#/settings');
    await expect(mp.getByRole('heading', { name: 'Appearance' })).toBeVisible();
    await expect(mp.getByTestId('alerts-section')).toHaveCount(0);
    const mApi = await apiFor(mp);
    expect((await mApi.get('/alerts/settings')).status).toBe(403);
    // A bill alert never reaches a member without Expenses access.
    expect(JSON.stringify((await mApi.get('/notifications')).body.items.map((n) => n.kind))).not.toContain('alert_bill');
    await mem.close();
  });
});
