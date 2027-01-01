// CEO (view only), sending sign-in details after adding someone, and access requests in the bell.
import { test, expect } from '@playwright/test';
import { AUTH, ANON, apiFor, uid, gotoView } from './helpers.js';

test.describe('CEO view-only role and new logins', () => {
  test.use({ storageState: AUTH.admin });

  test('add a CEO: the sign-in message is ready to send, and the CEO sees everything in view-only mode', async ({ page, browser }, info) => {
    const id = uid();
    const email = `ceo${id}@example.com`;
    await gotoView(page, '/users');
    await page.getByRole('button', { name: 'Add person' }).click();
    const m = page.locator('.modal[data-modal="add-user"]');
    await m.getByLabel('Full name').fill(`Cara Ceo ${id}`);
    await m.getByLabel('Work email').fill(email);
    await m.getByLabel('Role').selectOption('viewer');
    await expect(m).toContainText('cannot change anything');
    const pw = await page.getByTestId('temp-password').inputValue();
    expect(pw).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
    await m.getByRole('button', { name: 'Add person' }).click();
    const share = page.locator('.modal[data-modal="share-signin"]');
    await expect(share).toBeVisible();
    await expect(page.getByTestId('share-signin-text')).toContainText(email);
    await expect(page.getByTestId('share-signin-text')).toContainText(pw);
    await expect(page.getByTestId('share-signin-text')).toContainText('(view only)');
    await share.getByRole('button', { name: 'Done' }).click();

    // The CEO signs in on their own phone or computer, pasting the password with a trailing space.
    const ctx = await browser.newContext({ ...ANON, ...(info.project.use.viewport ? { viewport: info.project.use.viewport } : {}) });
    const p = await ctx.newPage();
    await p.goto('/');
    await p.getByLabel('Email').fill(email);
    await p.getByLabel('Password', { exact: true }).fill(`${pw} `);
    await p.getByRole('button', { name: 'Sign in' }).click();
    await expect(p.getByTestId('view-only-banner')).toBeVisible();
    await expect(p).toHaveURL(/#\/dashboard/); // starts on the whole-company view
    await expect(p.getByTestId('fab')).toHaveCount(0);
    await p.goto('/#/home');
    await expect(p.locator('[data-view="home"]')).toBeVisible();
    await expect(p.getByText('Get set up')).toHaveCount(0);
    await expect(p.locator('[data-view="home"]').getByRole('button', { name: 'New task' })).toHaveCount(0);
    await expect(p.getByTestId('quickadd-input')).toHaveCount(0);
    for (const path of ['/dashboard', '/assets', '/employees', '/reports']) {
      await p.goto(`/#${path}`);
      await expect(p.locator(`[data-view="${path.slice(1)}"]`)).toBeVisible();
    }
    await ctx.close();
  });

  test('NEGATIVE: the CEO cannot complete a task; the app explains it is view-only and nothing changes', async ({ page, browser }) => {
    const id = uid();
    const api = await apiFor(page);
    const title = `CEO cannot tick ${id}`;
    const t = (await api.post('/tasks', { title })).body;
    await api.post('/users', { name: `Cara Ceo ${id}`, email: `ceo2${id}@example.com`, role: 'viewer', password: 'Green9Valley11' });
    const ctx = await browser.newContext(ANON);
    const p = await ctx.newPage();
    await p.goto('/');
    await p.getByLabel('Email').fill(`ceo2${id}@example.com`);
    await p.getByLabel('Password', { exact: true }).fill('Green9Valley11');
    await p.getByRole('button', { name: 'Sign in' }).click();
    await expect(p.getByTestId('view-only-banner')).toBeVisible();
    await p.goto('/#/tasks');
    await p.getByTestId('task-row').filter({ hasText: title }).getByRole('checkbox', { name: /^Mark / }).click();
    await expect(p.locator('.toast').filter({ hasText: 'view-only' }).first()).toBeVisible();
    await ctx.close();
    const after = (await api.get(`/tasks/${t.id}`)).body;
    expect((after.task ?? after).status).toBe('todo');
  });

  test('an access request shows in the admin bell, also when that person already has an account', async ({ page, browser }) => {
    const id = uid();
    const ctx = await browser.newContext(ANON);
    const anon = await ctx.newPage();
    await anon.goto('/');
    await anon.getByRole('button', { name: 'Request access' }).click();
    await anon.getByLabel('Full name').fill(`Rita Req ${id}`);
    await anon.getByLabel(/email/i).fill(`rita${id}@example.com`);
    const sent = anon.waitForResponse((r) => r.url().endsWith('/api/auth/request-access'));
    await anon.getByRole('button', { name: /Send request/i }).click();
    expect((await sent).status()).toBe(200);
    // Someone with an account asks too (e.g. forgot they already have one).
    const r = await anon.request.post('/api/auth/request-access', { data: { name: `Admin Again ${id}`, email: (await (await apiFor(page)).get('/auth/me')).body.user.email } });
    expect(r.status()).toBe(200);
    await ctx.close();
    await gotoView(page, '/home');
    await page.getByRole('button', { name: 'Notifications' }).click();
    await expect(page.getByText(`Rita Req ${id} (rita${id}@example.com) asked for access`)).toBeVisible();
    await expect(page.getByText(new RegExp(`Admin Again ${id} .* already has an account`)).first()).toBeVisible();
    await page.getByText(`Rita Req ${id} (rita${id}@example.com) asked for access`).click();
    await expect(page).toHaveURL(/#\/users/);
    await expect(page.getByTestId('access-request').filter({ hasText: `rita${id}@example.com` })).toBeVisible();
  });
});
