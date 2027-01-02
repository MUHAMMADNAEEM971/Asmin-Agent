// "Start fresh" in Settings (Super Admin). The real clear-out is tested in tests/unit/clear-data.test.js,
// because these browser tests share one database; here: the window, Cancel, a wrong password, who sees it.
import { test, expect } from '@playwright/test';
import { AUTH, ANON, apiFor, gotoView } from './helpers.js';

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

  test('"Remove everything" explains that accounts go too; a wrong password removes nothing', async ({ page }) => {
    const api = await apiFor(page);
    await gotoView(page, '/settings');
    await page.getByTestId('start-fresh-open').click();
    const dlg = page.locator('.modal[data-modal="clear-data"]');
    await expect(dlg.getByText('Also removes every account')).toBeHidden();
    await page.getByTestId('clear-everything').check();
    await expect(dlg.getByText('Also removes every account')).toBeVisible();
    await expect(page.getByTestId('clear-confirm')).toHaveText('Delete everything');
    await page.getByTestId('clear-password').fill('Wrong1Password');
    await page.getByTestId('clear-confirm').click();
    await expect(dlg.locator('.field-error')).toContainText('not right');
    expect((await api.get('/auth/me')).status).toBe(200);
  });
  test('after "Delete everything" the window shows the setup code and stays up until "Go to setup"', async ({ page }) => {
    await gotoView(page, '/settings');
    let body = null;
    await page.route('**/api/system/clear-data', (r) => { body = r.request().postDataJSON(); return r.fulfill({ json: { ok: true, everything: true, removed: 9, setupCode: 'kf7m-29xq-pt4h', backup: 'asmin.db.before-clear-x.bak' } }); });
    await page.getByTestId('start-fresh-open').click();
    await page.getByTestId('clear-everything').check();
    await page.getByTestId('clear-password').fill('Office4Tasks!26');
    await page.getByTestId('clear-confirm').click();
    await expect(page.getByTestId('clear-setup-code')).toHaveText('kf7m-29xq-pt4h');
    expect(body).toMatchObject({ everything: true });
    await expect(page.getByTestId('clear-go-setup')).toBeVisible();
    await page.waitForTimeout(500);
    await expect(page.getByTestId('clear-setup-code')).toBeVisible();
  });
});

test.describe('Setup after "remove everything"', () => {
  test.use(ANON);
  test('the setup screen asks for the setup code and sends it; a plain setup screen has no code field', async ({ page }) => {
    let sent = null;
    await page.route('**/api/setup/status', (r) => r.fulfill({ json: { needsSetup: true, needsCode: true } }));
    await page.route('**/api/setup', (r) => { sent = r.request().postDataJSON(); return r.fulfill({ status: 403, json: { error: 'That setup code is not right.', field: 'setup_code' } }); });
    await page.goto('/');
    await expect(page.getByTestId('setup-code')).toBeFocused();
    await page.getByTestId('setup-code').fill('abcd-efgh-jkmn');
    await page.getByLabel('Your name').fill('New Owner');
    await page.getByLabel('Work email').fill('owner@example.test');
    await page.locator('input[name=password]').fill('Blue7Harbor99');
    await page.getByRole('button', { name: 'Create admin account' }).click();
    await expect(page.locator('.field-error')).toContainText('setup code is not right');
    expect(sent).toMatchObject({ setup_code: 'abcd-efgh-jkmn', email: 'owner@example.test' });
    // NEGATIVE: a normal new install shows no code field.
    await page.unroute('**/api/setup/status');
    await page.route('**/api/setup/status', (r) => r.fulfill({ json: { needsSetup: true } }));
    await page.reload();
    await expect(page.getByLabel('Your name')).toBeVisible();
    await expect(page.getByTestId('setup-code')).toHaveCount(0);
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
