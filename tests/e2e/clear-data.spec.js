// "Start fresh" in Settings (Super Admin). The real clear-out is tested in tests/unit/clear-data.test.js,
// because these browser tests share one database; here: the window, Cancel, a wrong password, who sees it.
import { test, expect } from '@playwright/test';
import { AUTH, apiFor, gotoView } from './helpers.js';

test.describe('Start fresh (Super Admin)', () => {
  test.use({ storageState: AUTH.admin });

  test('the card opens a window that names what goes and what stays; Cancel and a wrong password clear nothing', async ({ page }) => {
    const api = await apiFor(page);
    const before = (await api.get('/tasks')).body.length;
    await gotoView(page, '/settings');
    const card = page.getByTestId('start-fresh');
    await expect(card).toContainText('A backup is saved first');
    await card.getByTestId('start-fresh-open').click();
    const dlg = page.locator('.modal[data-modal="clear-data"]');
    await expect(dlg).toContainText('Kept: all people accounts');
    await dlg.getByRole('button', { name: 'Cancel' }).click();
    await expect(dlg).toHaveCount(0);
    await card.getByTestId('start-fresh-open').click();
    await page.getByTestId('clear-confirm').click();
    await expect(page.locator('.modal[data-modal="clear-data"] .field-error')).toContainText('Enter your password');
    await page.getByTestId('clear-password').fill('Wrong1Password');
    await page.getByTestId('clear-confirm').click();
    await expect(page.locator('.modal[data-modal="clear-data"] .field-error')).toContainText('not right');
    expect((await api.get('/tasks')).body.length).toBeGreaterThanOrEqual(before);
  });
});

for (const who of ['manager', 'member']) {
  test.describe(`NEGATIVE: ${who}`, () => {
    test.use({ storageState: AUTH[who] });
    test(`a ${who} does not see "Start fresh" and the server refuses`, async ({ page }) => {
      await gotoView(page, '/settings');
      await expect(page.getByRole('heading', { name: 'Keyboard shortcuts' })).toBeVisible();
      await expect(page.getByTestId('start-fresh')).toHaveCount(0);
      const api = await apiFor(page);
      expect((await api.post('/system/clear-data', { password: 'Whatever123' })).status).toBe(403);
    });
  });
}
