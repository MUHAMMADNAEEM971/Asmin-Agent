// Scenario group: forgot password by email, and view-only Expenses access (positive and negative).
import { test, expect } from '@playwright/test';
import { AUTH, ANON, apiFor, createUser, isMobile, login, uid, localDate } from './helpers.js';

async function adminApi(browser) {
  const ctx = await browser.newContext({ storageState: AUTH.admin });
  const api = await apiFor(await ctx.newPage());
  return { api, close: () => ctx.close() };
}
/** Reads the emails the test server "sent" (they are kept in memory, never delivered). */
async function mailTo(page, email) {
  const res = await page.request.get(`/__test/mail?to=${encodeURIComponent(email)}`);
  return res.json();
}

test.describe('Forgot password', () => {
  test.use(ANON);

  test('a person resets their own password from the emailed link and signs in with it', async ({ page, browser }) => {
    const a = await adminApi(browser);
    const user = await createUser(a.api, { role: 'member' });
    await a.close();

    await page.goto('/');
    await page.getByLabel('Email').fill(user.email);
    await page.getByTestId('forgot-link').click();
    const form = page.getByTestId('forgot-form');
    await expect(form.getByLabel('Email')).toHaveValue(user.email);
    await form.getByTestId('forgot-send').click();
    await expect(form.getByRole('status')).toContainText('a reset link is on its way');

    await expect.poll(async () => (await mailTo(page, user.email)).length).toBe(1);
    const [mail] = await mailTo(page, user.email);
    const link = mail.text.match(/https?:\/\/\S+#\/reset\?token=[\w-]+/)[0];
    await page.goto(link.replace(/^https?:\/\/[^/]+/, ''));

    const reset = page.getByTestId('reset-form');
    await expect(reset).toContainText(`For ${user.email}`);
    const newPw = `Fresh${uid()}pass7`;
    // NEGATIVE: the two boxes must match.
    await reset.getByLabel('New password', { exact: true }).fill(newPw);
    await reset.getByLabel('Type it again').fill(`${newPw}x`);
    await reset.getByTestId('reset-save').click();
    await expect(reset).toContainText('The two passwords are different.');
    await reset.getByLabel('Type it again').fill(newPw);
    await reset.getByTestId('reset-save').click();

    // Back on sign-in, with a note and the email filled in; the token is gone from the address bar.
    await expect(page.locator('.auth-card .banner')).toContainText('Your password was changed');
    expect(page.url()).not.toContain('token=');
    await expect(page.getByLabel('Email')).toHaveValue(user.email);
    await page.getByLabel('Password', { exact: true }).fill(newPw);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.locator('[data-view="home"]')).toBeVisible();
  });

  test('NEGATIVE: an unknown email gets the same answer and no email; a used or wrong link is refused', async ({ page, browser }) => {
    const ghost = `nobody.${uid()}@asmin.test`;
    await page.goto('/');
    await page.getByTestId('forgot-link').click();
    const form = page.getByTestId('forgot-form');
    // An empty or broken email is caught before sending.
    await form.getByTestId('forgot-send').click();
    await expect(form).toContainText('Enter the email you sign in with.');
    await form.getByLabel('Email').fill(ghost);
    await form.getByTestId('forgot-send').click();
    await expect(form.getByRole('status')).toContainText('a reset link is on its way');
    expect(await mailTo(page, ghost)).toEqual([]);

    await page.goto('/#/reset?token=this-token-does-not-exist-1234567890');
    await expect(page.getByTestId('reset-invalid')).toContainText('expired or was already used');
    await page.getByRole('button', { name: 'Ask for a new link' }).click();
    await expect(page.getByTestId('forgot-form')).toBeVisible();

    // A link that was already used stops working.
    const a = await adminApi(browser);
    const user = await createUser(a.api, { role: 'member' });
    await a.close();
    await page.request.post('/api/auth/forgot', { data: { email: user.email } });
    await expect.poll(async () => (await mailTo(page, user.email)).length).toBe(1);
    const token = (await mailTo(page, user.email))[0].text.match(/token=([\w-]+)/)[1];
    expect((await page.request.post('/api/auth/reset', { data: { token, password: `Fresh${uid()}pass7` } })).status()).toBe(200);
    await page.goto(`/#/reset?token=${token}`);
    await expect(page.getByTestId('reset-invalid')).toBeVisible();
  });
});

test.describe('View-only expenses', () => {
  test.use(ANON);

  test('a person with "Can view" sees the sheet, opens an entry read-only and can export, but has no buttons to change anything', async ({ page, browser }) => {
    const a = await adminApi(browser);
    const user = await createUser(a.api, { role: 'member' });
    expect((await a.api.patch(`/users/${user.id}`, { expense_access: 'view' })).status).toBe(200);
    const fund = (await a.api.post('/expense-funds', { name: `Viewable ${uid()}` })).body.fund;
    const details = `Printer paper ${uid()}`;
    expect((await a.api.post('/expenses', { fund_id: fund.id, kind: 'expense', date: localDate(0), details, amount: 2400, category: 'kitchen' })).status).toBe(201);
    await a.close();

    await login(page, user.email, user.password);
    await expect(page.locator('[data-view="home"]')).toBeVisible();
    if (!isMobile(page)) await expect(page.locator('.sidebar').getByRole('link', { name: 'Expenses' })).toBeVisible();
    await page.goto('/#/expenses');
    await expect(page.getByTestId('xp-view-only')).toBeVisible();
    await page.getByTestId('xp-fund').selectOption(String(fund.id));
    const row = page.locator('.xp-row').filter({ hasText: details });
    await expect(row).toBeVisible();
    // Regression: a skipped section once showed up as the word "null" when one fund was chosen.
    await expect(page.locator('[data-view="expenses"]')).not.toContainText(/\bnull\b/);
    for (const id of ['xp-add', 'xp-add-received', 'xp-import', 'xp-removed']) await expect(page.getByTestId(id)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Manage funds' })).toHaveCount(0);

    await row.click();
    const dlg = page.locator('[data-modal="expense-editor"]');
    await expect(dlg.getByRole('heading', { name: 'Entry details' })).toBeVisible();
    await expect(dlg.getByLabel('Details')).toHaveValue(details);
    await expect(dlg.getByLabel('Details')).toBeDisabled();
    await expect(dlg.getByLabel('Amount (Rs)')).toBeDisabled();
    for (const id of ['xp-save', 'xp-delete']) await expect(dlg.getByTestId(id)).toHaveCount(0);
    await expect(dlg.getByRole('button', { name: 'Add receipt' })).toHaveCount(0);
    await dlg.locator('.modal-foot').getByRole('button', { name: 'Close' }).click();

    await page.getByTestId('xp-export').click();
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: 'Download PDF' }).click()]);
    expect(dl.suggestedFilename()).toMatch(/\.pdf$/);

    // NEGATIVE: the server refuses changes even if someone calls the API directly.
    const api = await apiFor(page);
    const res = await api.post('/expenses', { fund_id: fund.id, kind: 'expense', date: localDate(0), details: 'sneaky', amount: 1 });
    expect(res.status).toBe(403);
    expect(res.body.error).toContain('view expenses but not change them');
  });
});

test.describe('People: Expenses access', () => {
  test.use({ storageState: AUTH.admin });

  test('admin gives a member view access from the People page; new people get the role default', async ({ page }) => {
    const api = await apiFor(page);
    const user = await createUser(api, { role: 'member' });
    await page.goto('/#/users');
    const rowEl = page.locator(`[data-user-email="${user.email}"]`);
    const sel = rowEl.getByTestId('expense-access');
    await expect(sel).toHaveValue('none');
    await sel.selectOption('view');
    await expect(page.locator('.toast').filter({ hasText: 'Expenses can view' })).toBeVisible();
    expect((await api.get('/users')).body.find((u) => u.id === user.id).expenseAccess).toBe('view');
    // Admin rows can't be limited.
    await expect(page.locator('[data-user-email="admin@asmin.test"]').getByTestId('expense-access')).toBeDisabled();

    await page.getByRole('button', { name: 'Add person' }).click();
    const dlg = page.locator('[data-modal="add-user"]');
    const access = dlg.getByTestId('new-expense-access');
    await expect(access).toHaveValue('none');
    await dlg.getByLabel('Role').selectOption('manager');
    await expect(access).toHaveValue('edit');
    await access.selectOption('view');
    const email = `viewer.${uid()}@asmin.test`;
    await dlg.getByLabel('Full name').fill('View Only Manager');
    await dlg.getByLabel('Work email').fill(email);
    await dlg.getByRole('button', { name: 'Add person' }).click();
    await expect(page.locator('.toast').filter({ hasText: 'View Only Manager added' })).toBeVisible();
    expect((await api.get('/users')).body.find((u) => u.email === email).expenseAccess).toBe('view');
  });

  test('NEGATIVE: a member without access sees no Expenses link and the page explains how to get access', async ({ browser }) => {
    const a = await adminApi(browser);
    const user = await createUser(a.api, { role: 'member' });
    await a.close();
    const ctx = await browser.newContext(ANON);
    const page = await ctx.newPage();
    await login(page, user.email, user.password);
    await expect(page.locator('[data-view="home"]')).toBeVisible();
    await expect(page.locator('.sidebar, .bottomnav').getByRole('link', { name: 'Expenses' })).toHaveCount(0);
    await page.goto('/#/expenses');
    await expect(page.getByText('Ask your admin to give you access')).toBeVisible();
    await ctx.close();
  });
});
