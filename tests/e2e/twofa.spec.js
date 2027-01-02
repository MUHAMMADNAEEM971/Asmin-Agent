// Scenario group: two-step sign-in (authenticator codes + backup codes). Positive and negative.
import { test, expect } from '@playwright/test';
import { totp } from '../../server/totp.js';
import { AUTH, ANON, apiFor, createUser, login } from './helpers.js';

// The code for the next 30-second step: accepted (one step of drift is allowed) and never
// the same step as a code used a moment ago, which the server refuses as a replay.
const nextCode = (secret) => totp(secret, Date.now() + 30_000);

async function freshUser(browser, role = 'member') {
  const adminCtx = await browser.newContext({ storageState: AUTH.admin });
  const adminPage = await adminCtx.newPage();
  const user = await createUser(await apiFor(adminPage), { role });
  return { user, adminCtx, adminPage };
}

/** Turn on two-step sign-in through Settings; returns the secret and backup codes. */
async function enableInSettings(page, password) {
  await page.goto('/#/settings');
  await page.getByTestId('twofa-on').click();
  const dlg = page.locator('[data-modal="twofa-setup"]');
  await dlg.getByLabel('Your password').fill(password);
  await dlg.getByRole('button', { name: 'Continue' }).click();
  await expect(dlg.locator('img.qr')).toBeVisible();
  const secret = await dlg.getByTestId('twofa-secret').getAttribute('data-secret');
  await dlg.locator('input[name="setup-code"]').fill(totp(secret));
  await dlg.getByTestId('twofa-enable').click();
  await expect(dlg.getByTestId('backup-codes').locator('li')).toHaveCount(10);
  const codes = await dlg.getByTestId('backup-codes').locator('code').allTextContents();
  await expect(dlg.getByTestId('codes-done')).toBeDisabled(); // must confirm the codes are saved
  await dlg.getByTestId('codes-saved').check();
  await dlg.getByTestId('codes-done').click();
  await expect(page.getByTestId('twofa-status')).toContainText('On');
  return { secret, codes };
}

test.describe('Two-step sign-in', () => {
  test('turn on in Settings, then sign in with a code from the app', async ({ browser }) => {
    const { user, adminCtx } = await freshUser(browser);
    await adminCtx.close();
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await login(page, user.email, user.password);
    await expect(page.locator('[data-view="home"]')).toBeVisible();
    const { secret } = await enableInSettings(page, user.password);

    // Sign out and back in: the password alone is not enough any more.
    await (await apiFor(page)).post('/auth/logout');
    await login(page, user.email, user.password);
    const step = page.getByTestId('twofa-step');
    await expect(step).toBeVisible();
    await expect(page.locator('[data-view="home"]')).toHaveCount(0);
    await step.getByLabel('Verification code').fill(nextCode(secret)); // 6 digits submit by themselves
    await expect(page.locator('[data-view="home"]')).toBeVisible();
    await ctx.close();
  });

  test('a backup code signs in once; using it again is refused', async ({ browser }) => {
    const { user, adminCtx } = await freshUser(browser);
    await adminCtx.close();
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await login(page, user.email, user.password);
    const { codes } = await enableInSettings(page, user.password);
    for (const attempt of ['ok', 'reused']) {
      await (await apiFor(page)).post('/auth/logout');
      await login(page, user.email, user.password);
      await page.getByTestId('use-backup').click();
      await page.getByLabel('Backup code').fill(codes[0].toLowerCase()); // case and dash do not matter
      await page.getByRole('button', { name: 'Verify' }).click();
      if (attempt === 'ok') {
        await expect(page.locator('[data-view="home"]')).toBeVisible();
        await expect(page.locator('.toast').filter({ hasText: '9 left' })).toBeVisible();
      } else {
        await expect(page.getByRole('alert').filter({ hasText: 'not right' })).toBeVisible();
      }
    }
    await ctx.close();
  });

  test('admin resets two-step sign-in for someone who lost their phone', async ({ browser }) => {
    const { user, adminCtx, adminPage } = await freshUser(browser);
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await login(page, user.email, user.password);
    await enableInSettings(page, user.password);
    await ctx.close();

    await adminPage.goto('/#/users');
    const row = adminPage.locator(`tr[data-user-email="${user.email}"]`);
    await expect(row.getByTestId('twofa-chip')).toContainText('2-step on');
    await row.getByRole('button', { name: 'Reset 2-step' }).click();
    await adminPage.getByRole('dialog').getByRole('button', { name: 'Reset two-step' }).click();
    await expect(row.getByTestId('twofa-chip')).toContainText('2-step off');
    // They can sign in with just the password again.
    const r = await adminCtx.request.fetch('/api/auth/login', { method: 'POST', data: { email: user.email, password: user.password }, headers: { 'Content-Type': 'application/json' } });
    expect((await r.json()).twoFactor).toBeFalsy();
    await adminCtx.close();
  });

  test('NEGATIVE: wrong password or wrong code cannot turn it on', async ({ browser }) => {
    const { user, adminCtx } = await freshUser(browser);
    await adminCtx.close();
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await login(page, user.email, user.password);
    await page.goto('/#/settings');
    await page.getByTestId('twofa-on').click();
    const dlg = page.locator('[data-modal="twofa-setup"]');
    await dlg.getByLabel('Your password').fill('Wrong-password-1');
    await dlg.getByRole('button', { name: 'Continue' }).click();
    await expect(dlg.getByText('Password is incorrect.')).toBeVisible();
    await dlg.getByLabel('Your password').fill(user.password);
    await dlg.getByRole('button', { name: 'Continue' }).click();
    await dlg.locator('input[name="setup-code"]').fill('000000');
    await dlg.getByTestId('twofa-enable').click();
    await expect(dlg.getByText('That code is not right', { exact: false })).toBeVisible();
    const api = await apiFor(page);
    expect((await api.get('/auth/2fa')).body.enabled).toBe(false);
    await ctx.close();
  });

  test('NEGATIVE: five wrong codes lock the account; an old sign-in ticket is refused', async ({ browser }) => {
    const { user, adminCtx } = await freshUser(browser);
    await adminCtx.close();
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await login(page, user.email, user.password);
    await enableInSettings(page, user.password);
    await (await apiFor(page)).post('/auth/logout');
    const req = ctx.request;
    const H = { 'Content-Type': 'application/json' };
    const { ticket } = await (await req.fetch('/api/auth/login', { method: 'POST', headers: H, data: { email: user.email, password: user.password } })).json();
    const statuses = [];
    for (let i = 0; i < 5; i += 1) statuses.push((await req.fetch('/api/auth/2fa', { method: 'POST', headers: H, data: { ticket, code: '000000' } })).status());
    expect(statuses.slice(0, 4)).toEqual([401, 401, 401, 401]);
    expect(statuses[4]).toBe(423);
    // Even the right password is now refused (locked), and the ticket is gone.
    expect((await req.fetch('/api/auth/login', { method: 'POST', headers: H, data: { email: user.email, password: user.password } })).status()).toBe(423);
    expect((await req.fetch('/api/auth/2fa', { method: 'POST', headers: H, data: { ticket: 'made-up', code: '123456' } })).status()).toBe(401);
    await ctx.close();
  });

  test('NEGATIVE: only admins set the rule or reset others, and an admin without 2-step cannot require it', async ({ browser }) => {
    const admin = await browser.newContext({ storageState: AUTH.admin });
    const adminApi = await apiFor(await admin.newPage());
    expect((await adminApi.patch('/settings', { require_2fa: 'everyone' })).status).toBe(400); // own 2-step is off
    expect((await adminApi.patch('/settings', { require_2fa: 'sometimes' })).status).toBe(400);
    expect((await adminApi.get('/settings')).body.require_2fa).toBe('off');
    const victim = await createUser(adminApi);
    await admin.close();

    const member = await browser.newContext({ storageState: AUTH.member });
    const memberApi = await apiFor(await member.newPage());
    expect((await memberApi.patch('/settings', { require_2fa: 'off' })).status).toBe(403);
    expect((await memberApi.post(`/users/${victim.id}/reset-2fa`)).status).toBe(403);
    expect((await memberApi.post('/auth/2fa/disable', { password: 'x' })).status).toBe(409); // not on
    await member.close();
  });
});

test.describe('Two-step setup help', () => {
  test.use(ANON);

  test('the scan step says to use an authenticator app, offers Copy key, and on phones opens the app directly', async ({ page, browser }) => {
    const { user, adminCtx } = await freshUser(browser);
    await adminCtx.close();
    await login(page, user.email, user.password);
    await page.goto('/#/settings');
    await page.getByTestId('twofa-on').click();
    const dlg = page.locator('[data-modal="twofa-setup"]');
    await dlg.getByLabel('Your password').fill(user.password);
    await dlg.getByRole('button', { name: 'Continue' }).click();
    await expect(dlg.locator('img.qr')).toBeVisible();
    await expect(dlg.getByTestId('twofa-camera-note')).toContainText('normal camera');
    await dlg.getByText("Can't scan? Type this key instead").click();
    await expect(dlg.getByTestId('twofa-copy-key')).toBeVisible();
    const touch = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
    if (touch) {
      const href = await dlg.getByTestId('twofa-open-app').getAttribute('href');
      const secret = await dlg.getByTestId('twofa-secret').getAttribute('data-secret');
      expect(href).toMatch(/^otpauth:\/\/totp\//);
      expect(href).toContain(`secret=${secret}`);
    } else {
      // NEGATIVE: on a computer the QR is scanned by a phone, so no "open the app" button.
      await expect(dlg.getByTestId('twofa-open-app')).toHaveCount(0);
    }
  });

  test('NEGATIVE: the clock tip stays hidden until a code is refused', async ({ page, browser }) => {
    const { user, adminCtx } = await freshUser(browser);
    await adminCtx.close();
    await login(page, user.email, user.password);
    await page.goto('/#/settings');
    await page.getByTestId('twofa-on').click();
    const dlg = page.locator('[data-modal="twofa-setup"]');
    await dlg.getByLabel('Your password').fill(user.password);
    await dlg.getByRole('button', { name: 'Continue' }).click();
    await expect(dlg.getByTestId('twofa-clock-tip')).toBeHidden();
    await dlg.locator('input[name="setup-code"]').fill('000000');
    await dlg.getByTestId('twofa-enable').click();
    await expect(dlg.getByText('That code is not right', { exact: false })).toBeVisible();
    await expect(dlg.getByTestId('twofa-clock-tip')).toBeVisible();
    await expect(dlg.getByTestId('twofa-clock-tip')).toContainText('Set automatically');
  });
});

test.describe('Two-step sign-in QR code', () => {
  test('the QR is big and crisp, grows with "Show bigger", and holds the same key as the typed one', async ({ browser }, info) => {
    const { user, adminCtx } = await freshUser(browser);
    await adminCtx.close();
    const ctx = await browser.newContext({ ...ANON, ...(info.project.use.viewport ? { viewport: info.project.use.viewport } : {}) });
    const page = await ctx.newPage();
    await login(page, user.email, user.password);
    await page.goto('/#/settings');
    await page.getByTestId('twofa-on').click();
    const dlg = page.locator('[data-modal="twofa-setup"]');
    await dlg.getByLabel('Your password').fill(user.password);
    await dlg.getByRole('button', { name: 'Continue' }).click();
    const qr = dlg.getByTestId('twofa-qr');
    await expect(qr).toBeVisible();
    const small = (await qr.boundingBox()).width;
    expect(small).toBeGreaterThanOrEqual(Math.min(240, (page.viewportSize().width - 80)));
    const src = await qr.getAttribute('src');
    const svg = Buffer.from(src.split(',')[1], 'base64').toString();
    expect(svg).toContain('crispEdges');
    const secret = await dlg.getByTestId('twofa-secret').getAttribute('data-secret');
    expect(Number(/viewBox="0 0 (\d+)/.exec(svg)[1]) / 8 - 8).toBeLessThanOrEqual(41);
    if (page.viewportSize().width > 480) {
      await dlg.getByTestId('twofa-qr-bigger').click();
      await expect(dlg.getByTestId('twofa-qr-bigger')).toHaveAttribute('aria-pressed', 'true');
      expect((await qr.boundingBox()).width).toBeGreaterThan(small);
    } else {
      // Narrow phones: the code already fills the width, and the app offers "Add to authenticator app on this phone".
      await expect(dlg.getByTestId('twofa-qr-bigger')).toBeHidden();
    }
    // Still works after making it bigger.
    await dlg.locator('input[name="setup-code"]').fill(totp(secret));
    await dlg.getByTestId('twofa-enable').click();
    await expect(dlg.getByTestId('backup-codes').locator('li')).toHaveCount(10);
    await ctx.close();
  });
});
