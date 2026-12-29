// Scenario group: "Request access" on the sign-in page, approved or rejected on the People page.
import { test, expect } from '@playwright/test';
import { ADMIN, AUTH, ANON, apiFor, uid } from './helpers.js';

const mailTo = async (page, email) => (await page.request.get(`/__test/mail?to=${encodeURIComponent(email)}`)).json();

test.describe('Request access', () => {
  test('a newcomer asks, the admin approves on People, and the newcomer signs in', async ({ browser }) => {
    const id = uid();
    const who = { name: `Newcomer ${id}`, email: `newcomer.${id}@asmin.test`, password: `Start${id}pass8` };

    // 1. The newcomer, signed out.
    const anonCtx = await browser.newContext(ANON);
    const page = await anonCtx.newPage();
    await page.goto('/');
    await expect(page.getByTestId('request-box')).toContainText("Don't have an account?");
    await page.getByTestId('request-link').click();
    const form = page.getByTestId('request-form');
    // NEGATIVE: name and a valid email are required.
    await form.getByTestId('request-send').click();
    await expect(form).toContainText('Enter your full name.');
    await form.getByLabel('Your full name').fill(who.name);
    await form.getByLabel('Your work email').fill('not-an-email');
    await form.getByTestId('request-send').click();
    await expect(form).toContainText('Enter a valid email address');
    await form.getByLabel('Your work email').fill(who.email);
    await form.getByLabel('Note for the admin (optional)').fill('Joined the accounts team');
    await form.getByTestId('request-send').click();
    await expect(form.getByRole('status')).toContainText('Your request was sent to the admin');
    await expect(form.getByTestId('request-send')).toBeHidden();
    // NEGATIVE: no account yet, so signing in fails.
    await page.getByRole('button', { name: 'Back to sign in' }).click();
    await page.getByLabel('Email').fill(who.email);
    await page.getByLabel('Password', { exact: true }).fill(who.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.locator('.auth-card .banner')).toBeVisible();
    await expect(page.locator('[data-view="home"]')).toHaveCount(0);

    // 2. The admin approves on the People page.
    const adminCtx = await browser.newContext({ storageState: AUTH.admin });
    const ap = await adminCtx.newPage();
    await ap.goto('/#/users');
    const req = ap.getByTestId('access-request').filter({ hasText: who.email });
    await expect(req).toContainText('Joined the accounts team');
    await req.getByRole('button', { name: 'Approve' }).click();
    const dlg = ap.getByRole('dialog');
    await expect(dlg.getByLabel('Full name')).toHaveValue(who.name);
    await expect(dlg.getByLabel('Work email')).toHaveValue(who.email);
    await expect(dlg.getByLabel('Work email')).not.toBeEditable();
    await dlg.getByLabel('Expenses access').selectOption('view');
    await dlg.getByTestId('temp-password').fill(who.password);
    await dlg.getByRole('button', { name: 'Approve and add' }).click();
    await expect(ap.locator('.toast').filter({ hasText: `${who.name} approved` })).toBeVisible();
    await expect(req).toHaveCount(0);
    await expect(ap.locator(`tr[data-user-email="${who.email}"]`)).toBeVisible();
    await expect(ap.locator(`tr[data-user-email="${who.email}"]`).getByTestId('expense-access')).toHaveValue('view');
    await expect.poll(async () => (await mailTo(ap, who.email)).length).toBe(1);
    expect((await mailTo(ap, who.email))[0].subject).toContain('approved');
    await adminCtx.close();

    // 3. Now the newcomer can sign in.
    await page.getByLabel('Password', { exact: true }).fill(who.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.locator('[data-view="home"]')).toBeVisible();
    await anonCtx.close();
  });

  test('NEGATIVE: a rejected request never becomes an account, and asking again does not bring it back', async ({ browser }) => {
    const id = uid();
    const email = `stranger.${id}@asmin.test`;
    const anonCtx = await browser.newContext(ANON);
    const page = await anonCtx.newPage();
    await page.goto('/');
    await page.getByTestId('request-link').click();
    await page.getByLabel('Your full name').fill(`Stranger ${id}`);
    await page.getByLabel('Your work email').fill(email);
    await page.getByTestId('request-send').click();
    await expect(page.getByTestId('request-form').getByRole('status')).toContainText('sent to the admin');

    const adminCtx = await browser.newContext({ storageState: AUTH.admin });
    const ap = await adminCtx.newPage();
    await ap.goto('/#/users');
    const req = ap.getByTestId('access-request').filter({ hasText: email });
    await req.getByRole('button', { name: 'Reject' }).click();
    await ap.getByRole('dialog').getByRole('button', { name: 'Reject' }).click();
    await expect(req).toHaveCount(0);
    await expect(ap.locator(`tr[data-user-email="${email}"]`)).toHaveCount(0);

    // Asking again the same day gives the same friendly answer but no new request.
    await page.getByRole('button', { name: 'Back to sign in' }).click();
    await page.getByTestId('request-link').click();
    await page.getByLabel('Your full name').fill(`Stranger ${id}`);
    await page.getByLabel('Your work email').fill(email);
    await page.getByTestId('request-send').click();
    await expect(page.getByTestId('request-form').getByRole('status')).toContainText('sent to the admin');
    const api = await apiFor(ap);
    expect((await api.get('/access-requests')).body.pending.some((p) => p.email === email)).toBe(false);
    await adminCtx.close();
    await anonCtx.close();
  });

  test('NEGATIVE: members and managers cannot see or decide requests', async ({ browser }) => {
    for (const role of ['member', 'manager']) {
      const ctx = await browser.newContext({ storageState: AUTH[role] });
      const page = await ctx.newPage();
      await page.goto('/#/home');
      const api = await apiFor(page);
      expect((await api.get('/access-requests')).status).toBe(403);
      expect((await api.post('/access-requests/settings', { enabled: false })).status).toBe(403);
      await ctx.close();
    }
  });
});

test.describe('Setup screen: "Already have an account? Sign in"', () => {
  test.use(ANON);
  // The shared test database already has accounts, so the empty state is simulated for the browser only.
  const asIfEmpty = (page) => page.route('**/api/setup/status', (r) => r.fulfill({ json: { needsSetup: true } }));

  test('the setup screen offers Sign in, and an existing account can sign in from there', async ({ page }) => {
    await asIfEmpty(page);
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Set up Opsly' })).toBeVisible();
    await page.getByTestId('setup-signin-link').click();
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
    await expect(page.locator('.auth-card .banner')).toContainText('no accounts saved yet');
    await expect(page.getByTestId('request-box')).toHaveCount(0); // nobody to approve yet
    await page.getByLabel('Email').fill(ADMIN.email);
    await page.getByLabel('Password', { exact: true }).fill(ADMIN.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.locator('[data-view="home"]')).toBeVisible();
  });

  test('NEGATIVE: an unknown account gets a clear warning not to create a new one, and can go back to setup', async ({ page }) => {
    await asIfEmpty(page);
    await page.goto('/');
    await page.getByLabel('Work email').fill(`lost.${uid()}@asmin.test`);
    await page.getByTestId('setup-signin-link').click();
    await page.getByLabel('Password', { exact: true }).fill('Wrong9password1');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.locator('.auth-card .banner')).toContainText('Do not create a new account yet');
    await page.getByRole('button', { name: 'Create the first admin account' }).click();
    await expect(page.getByRole('heading', { name: 'Set up Opsly' })).toBeVisible();
  });
});
