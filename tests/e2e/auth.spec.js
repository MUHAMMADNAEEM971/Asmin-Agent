// Scenario group: sign-in, sign-out, lockout, sessions (positive + negative).
import { test, expect } from '@playwright/test';
import { AUTH, ADMIN, ANON, apiFor, createUser, login, uid } from './helpers.js';

test.describe('Sign in (positive)', () => {
  test('valid user signs in and lands on Home with their name', async ({ browser }) => {
    const adminCtx = await browser.newContext({ storageState: AUTH.admin });
    const user = await createUser(await apiFor(await adminCtx.newPage()), { name: 'Zara Khan' });
    await adminCtx.close();

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await login(page, user.email, user.password);
    await expect(page.locator('[data-view="home"] h1')).toContainText('Zara');
    await expect(page.getByTestId('setup-card')).toBeVisible();
    // Session survives a reload (no forced re-login).
    await page.reload();
    await expect(page.locator('[data-view="home"] h1')).toContainText('Zara');
    await ctx.close();
  });

  test('email is case-insensitive and trimmed', async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await login(page, `  ${ADMIN.email.toUpperCase()} `, ADMIN.password);
    await expect(page.locator('[data-view="home"]')).toBeVisible();
    await ctx.close();
  });

  test('show-password toggle reveals and hides the password', async ({ page }) => {
    await page.goto('/');
    const pw = page.getByLabel('Password', { exact: true });
    await pw.fill('secret123');
    await expect(pw).toHaveAttribute('type', 'password');
    await page.getByRole('button', { name: 'Show password' }).click();
    await expect(pw).toHaveAttribute('type', 'text');
    await page.getByRole('button', { name: 'Hide password' }).click();
    await expect(pw).toHaveAttribute('type', 'password');
  });
});

test.describe('Sign in (negative / reverse)', () => {
  test('wrong password shows a generic error and clears the password', async ({ page }) => {
    await login(page, ADMIN.email, 'WrongPassword1');
    await expect(page.getByRole('alert')).toContainText('Email or password is incorrect');
    await expect(page.getByLabel('Password', { exact: true })).toHaveValue('');
    await expect(page.locator('.shell')).toHaveCount(0);
  });

  test('unknown email gets the SAME message (no account enumeration)', async ({ page }) => {
    await login(page, `nobody.${uid()}@asmin.test`, 'WhateverPass1');
    await expect(page.getByRole('alert')).toContainText('Email or password is incorrect');
  });

  test('empty fields are validated before sending', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByText('Enter your email.')).toBeVisible();
    await page.getByLabel('Email').fill(ADMIN.email);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByText('Enter your password.')).toBeVisible();
  });

  test('account locks after 5 failed attempts, even the right password is refused', async ({ browser }) => {
    const adminCtx = await browser.newContext({ storageState: AUTH.admin });
    const adminApi = await apiFor(await adminCtx.newPage());
    const user = await createUser(adminApi);

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    for (let i = 0; i < 5; i += 1) {
      await login(page, user.email, `Wrong${i}Password`);
      await expect(page.getByRole('alert')).toBeVisible();
    }
    await login(page, user.email, user.password);
    await expect(page.getByRole('alert')).toContainText('Too many failed attempts');
    // Audit log captured the lock.
    const audit = await adminApi.get('/audit?action=auth.locked');
    expect(audit.body.some((e) => e.target === `user:${user.id}`)).toBeTruthy();
    // Admin password reset unlocks the account.
    expect((await adminApi.post(`/users/${user.id}/reset-password`, { password: 'Unlocked2026x' })).status).toBe(200);
    await login(page, user.email, 'Unlocked2026x');
    await expect(page.locator('[data-view="home"]')).toBeVisible();
    await ctx.close(); await adminCtx.close();
  });

  test('deactivated user cannot sign in', async ({ browser }) => {
    const adminCtx = await browser.newContext({ storageState: AUTH.admin });
    const adminApi = await apiFor(await adminCtx.newPage());
    const user = await createUser(adminApi);
    await adminApi.patch(`/users/${user.id}`, { active: false });
    const page = await (await browser.newContext()).newPage();
    await login(page, user.email, user.password);
    await expect(page.getByRole('alert')).toContainText('deactivated');
    await adminCtx.close();
  });
});

test.describe('Sessions', () => {
  test('sign out ends the session: reload and back button do not get back in', async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await login(page, ADMIN.email, ADMIN.password);
    await expect(page.locator('[data-view="home"]')).toBeVisible();
    await page.goto('/#/settings');
    await page.locator('[data-view="settings"]').getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
    await page.goBack();
    await page.reload();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
    expect((await page.request.get('/api/tasks')).status()).toBe(401);
    await ctx.close();
  });

  test('deactivating a user kills their open session immediately', async ({ browser }) => {
    const adminCtx = await browser.newContext({ storageState: AUTH.admin });
    const adminApi = await apiFor(await adminCtx.newPage());
    const user = await createUser(adminApi);
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await login(page, user.email, user.password);
    await expect(page.locator('[data-view="home"]')).toBeVisible();
    await adminApi.patch(`/users/${user.id}`, { active: false });
    await page.goto('/#/tasks');
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
    await ctx.close(); await adminCtx.close();
  });

  test('changing password signs out other devices', async ({ browser }) => {
    test.skip(test.info().project.name !== 'Desktop 1440', 'API-level check; one device is enough');
    const adminCtx = await browser.newContext({ storageState: AUTH.admin });
    const user = await createUser(await apiFor(await adminCtx.newPage()));
    const a = await (await browser.newContext()).newPage();
    const b = await (await browser.newContext()).newPage();
    await login(a, user.email, user.password);
    await login(b, user.email, user.password);
    await expect(b.locator('[data-view="home"]')).toBeVisible();
    await a.goto('/#/settings');
    await a.getByLabel('Current password').fill(user.password);
    await a.getByLabel('New password').fill('BrandNewPass99');
    await a.getByRole('button', { name: 'Change password' }).click();
    await expect(a.locator('.toast')).toContainText('Password changed');
    expect((await b.request.get('/api/tasks')).status()).toBe(401);
    expect((await a.request.get('/api/tasks')).status()).toBe(200);
    await adminCtx.close();
  });

  test('first-run setup cannot be repeated to create a second "owner"', async ({ request }) => {
    test.skip(test.info().project.name !== 'Desktop 1440', 'API-level check');
    const r = await request.post('/api/setup', { data: { name: 'Evil', email: `evil.${uid()}@x.io`, password: 'EvilPass12345' } });
    expect(r.status()).toBe(409);
  });
});

test.describe('Sign-in page layout in dark mode', () => {
  test.use({ ...ANON, colorScheme: 'dark' });

  test('the brand panel stays deep blue, so its white text is readable', async ({ page }) => {
    test.skip(page.viewportSize().width <= 900, 'The brand panel is hidden on small screens');
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    const bg = await page.locator('.auth-side').evaluate((el) => getComputedStyle(el).backgroundImage);
    expect(bg).toContain('rgb(36, 50, 221)');
    // NEGATIVE: the lighter dark-theme blue (#8c94ff) must not be used behind white text.
    expect(bg).not.toContain('rgb(140, 148, 255)');
  });

  test('the heading and the line under it do not overlap', async ({ page }) => {
    await page.goto('/');
    // Measure once styles and fonts have settled (a busy phone can paint before the stylesheet lands).
    await page.evaluate(() => document.fonts.ready);
    await expect.poll(async () => {
      const title = await page.locator('.auth-card h1').boundingBox();
      const sub = await page.locator('.auth-card .sub').boundingBox();
      return sub.y - (title.y + title.height);
    }).toBeGreaterThanOrEqual(0);
  });
});
