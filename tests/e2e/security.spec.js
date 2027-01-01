// Scenario group: Super Admin, login history, locked accounts and signed-in devices, on every device.
import { test, expect } from '@playwright/test';
import { AUTH, ANON, apiFor, createUser, login, gotoView } from './helpers.js';

async function adminApi(browser) {
  const ctx = await browser.newContext({ storageState: AUTH.admin });
  const api = await apiFor(await ctx.newPage());
  return { api, close: () => ctx.close() };
}
const userRow = (page, email) => page.locator(`tr[data-user-email="${email}"]`);

test.describe('Security (Super Admin)', () => {
  test.use({ storageState: AUTH.admin });

  test('the company owner is Super Admin; locked people are shown and can be unlocked; history lists failed attempts', async ({ page, browser }) => {
    const a = await adminApi(browser);
    const victim = await createUser(a.api, { role: 'member' });
    await a.close();
    const stranger = await browser.newContext(ANON);
    for (let i = 0; i < 5; i += 1) await stranger.request.post('/api/auth/login', { data: { email: victim.email, password: 'Wrong1Password' } });
    await stranger.close();

    await gotoView(page, '/users');
    await expect(userRow(page, 'admin@asmin.test').getByTestId('super-chip')).toBeVisible();
    const row = userRow(page, victim.email);
    await expect(row.getByTestId('locked-chip')).toBeVisible();

    await gotoView(page, '/security');
    await page.getByTestId('logins-user').selectOption(String(victim.id));
    await page.getByTestId('logins-result').selectOption('failed');
    await expect(page.getByTestId('login-row').first()).toContainText('Account locked');
    await expect(page.getByTestId('login-row').filter({ hasText: 'Wrong password' })).toHaveCount(4);
    await expect(page.getByTestId('locked-warning').filter({ hasText: victim.name })).toBeVisible();

    await gotoView(page, '/users');
    await row.getByTestId('unlock-user').click();
    await expect(row.getByTestId('locked-chip')).toHaveCount(0);
    const again = await browser.newContext(ANON);
    expect((await again.request.post('/api/auth/login', { data: { email: victim.email, password: victim.password } })).status()).toBe(200);
    await again.close();
  });

  test('sign out all of someone\'s devices from People', async ({ page, browser }) => {
    const a = await adminApi(browser);
    const u = await createUser(a.api, { role: 'member' });
    await a.close();
    const theirs = await browser.newContext(ANON);
    await theirs.request.post('/api/auth/login', { data: { email: u.email, password: u.password } });
    expect((await theirs.request.get('/api/auth/me')).status()).toBe(200);
    await gotoView(page, '/users');
    await userRow(page, u.email).getByTestId('user-more').click();
    await page.getByRole('menuitem', { name: 'Sign out all their devices' }).click();
    await page.locator('.modal[data-modal="confirm"]').getByRole('button', { name: 'Sign out everywhere' }).click();
    await expect(page.getByText(`${u.name} signed out of 1 device`)).toBeVisible();
    expect((await theirs.request.get('/api/auth/me')).status()).toBe(401);
    await theirs.close();
  });
});

test.describe('Security (roles and own devices)', () => {
  test.use(ANON);

  test('NEGATIVE: a plain admin cannot change admins; a member cannot open Security', async ({ page, browser }) => {
    const a = await adminApi(browser);
    const plain = await createUser(a.api, { role: 'admin' });
    const mem = await createUser(a.api, { role: 'member' });
    await a.close();
    await login(page, plain.email, plain.password);
    await expect(page.locator('[data-view="home"]')).toBeVisible();
    await gotoView(page, '/users');
    const owner = userRow(page, 'admin@asmin.test');
    await expect(owner.getByRole('combobox', { name: /^Role for/ })).toBeDisabled();
    await expect(owner.getByRole('button', { name: 'Deactivate' })).toHaveCount(0);
    await expect(owner.getByRole('button', { name: 'Reset password' })).toHaveCount(0);
    await expect(userRow(page, mem.email).getByRole('button', { name: 'Deactivate' })).toBeVisible();
    await page.getByRole('button', { name: 'Add person' }).click();
    await expect(page.locator('.modal[data-modal="add-user"] select[name="role"] option[value="admin"]')).toHaveCount(0);
    await page.keyboard.press('Escape');
    const res = await page.request.post('/api/users', { data: { name: 'X', email: 'x-admin@asmin.test', password: 'Purple4Ocean77', role: 'admin' }, headers: { 'X-CSRF-Token': (await (await page.request.get('/api/auth/me')).json()).csrf } });
    expect(res.status()).toBe(403);

    await page.context().clearCookies();
    await login(page, mem.email, mem.password);
    await expect(page.locator('[data-view="home"]')).toBeVisible();
    await page.goto('/#/security');
    await expect(page.getByText('Admins only')).toBeVisible();
    expect((await page.request.get('/api/security/logins')).status()).toBe(403);
  });

  test('everyone sees where they are signed in and can sign out another device from Settings', async ({ page, browser }) => {
    const a = await adminApi(browser);
    const u = await createUser(a.api, { role: 'member' });
    await a.close();
    const other = await browser.newContext(ANON);
    await other.request.post('/api/auth/login', { data: { email: u.email, password: u.password }, headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1' } });
    await login(page, u.email, u.password);
    await expect(page.locator('[data-view="home"]')).toBeVisible();
    await gotoView(page, '/settings');
    const devices = page.getByTestId('my-devices');
    await expect(devices.locator('li')).toHaveCount(2);
    await expect(devices.locator('li[data-current="true"]')).toContainText('This device');
    await devices.getByRole('button', { name: 'Sign out Safari on iPhone' }).click();
    await expect(devices.locator('li')).toHaveCount(1);
    expect((await other.request.get('/api/auth/me')).status()).toBe(401);
    await page.getByTestId('my-logins').locator('summary').click();
    await expect(page.getByTestId('my-logins')).toContainText('Signed in');
    await other.close();
  });
});
