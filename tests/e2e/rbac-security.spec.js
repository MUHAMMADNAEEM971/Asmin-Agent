// Scenario group: roles & permissions + web security (reverse / abuse scenarios).
import { test, expect } from '@playwright/test';
import { AUTH, ANON, apiFor, uid, drawer, gotoView, createTaskApi, isMobile } from './helpers.js';

const apiOnly = () => test.skip(test.info().project.name !== 'Desktop 1440', 'API-level check; one device is enough');

test.describe('Member permissions (UI)', () => {
  test.use({ storageState: AUTH.member });

  test('member does not see admin pages; direct URL shows "Admins only"', async ({ page }) => {
    await gotoView(page, '/home');
    if (!isMobile(page)) {
      await expect(page.locator('.sidebar').getByRole('link', { name: 'People' })).toHaveCount(0);
      await expect(page.locator('.sidebar').getByRole('link', { name: 'Audit log' })).toHaveCount(0);
    }
    await page.goto('/#/audit');
    await expect(page.getByText('Admins only')).toBeVisible();
    await page.goto('/#/users');
    await expect(page.getByText('Admins only')).toBeVisible();
  });

  test("member opens someone else's task: read-only, no Save or Delete", async ({ browser, page }) => {
    const adminCtx = await browser.newContext({ storageState: AUTH.admin });
    const adminApi = await apiFor(await adminCtx.newPage());
    const task = await createTaskApi(adminApi, { title: `Admin private task ${uid()}` });
    await page.goto(`/#/tasks?task=${task.id}`);
    await expect(drawer(page).getByText('You can view this task')).toBeVisible();
    await expect(drawer(page).getByLabel('Task title')).toBeDisabled();
    await expect(drawer(page).getByTestId('save-task')).toHaveCount(0);
    await expect(drawer(page).getByTestId('delete-task')).toHaveCount(0);
    await adminCtx.close();
  });

  test('member CAN edit a task assigned to them', async ({ browser, page }) => {
    const adminCtx = await browser.newContext({ storageState: AUTH.admin });
    const adminApi = await apiFor(await adminCtx.newPage());
    const me = (await (await page.request.get('/api/auth/me')).json()).user;
    const task = await createTaskApi(adminApi, { title: `Assigned to member ${uid()}`, assignee_id: me.id });
    await page.goto(`/#/tasks?task=${task.id}`);
    await drawer(page).getByLabel('Status').selectOption('in_progress');
    await drawer(page).getByTestId('save-task').click();
    await expect(page.locator('.toast').filter({ hasText: 'Changes saved' })).toBeVisible();
    await expect(drawer(page).getByTestId('delete-task')).toHaveCount(0); // assignee may edit, not delete
    await adminCtx.close();
  });
});

test.describe('Member permissions (API bypass attempts)', () => {
  test.use({ storageState: AUTH.member });

  test('member cannot call admin APIs or tamper with others\' tasks', async ({ browser, page }) => {
    apiOnly();
    const api = await apiFor(page);
    expect((await api.get('/audit')).status).toBe(403);
    expect((await api.post('/users', { name: 'X', email: `x${uid()}@a.io`, password: 'Abcdefgh123', role: 'admin' })).status).toBe(403);
    expect((await api.patch('/users/1', { role: 'member' })).status).toBe(403);

    const adminCtx = await browser.newContext({ storageState: AUTH.admin });
    const adminApi = await apiFor(await adminCtx.newPage());
    const task = await createTaskApi(adminApi, { title: `Protected ${uid()}` });
    expect((await api.patch(`/tasks/${task.id}`, { version: task.version, title: 'hacked' })).status).toBe(403);
    expect((await api.del(`/tasks/${task.id}`)).status).toBe(403);
    expect((await api.del(`/tasks/${task.id}/permanent`, { confirmTitle: task.title })).status).toBe(403);
    // Denials are written to the audit log.
    const audit = await adminApi.get('/audit?action=access.denied');
    expect(audit.body.some((e) => e.target === `task:${task.id}`)).toBeTruthy();
    // Task is untouched.
    expect((await adminApi.get(`/tasks/${task.id}`)).body.task.title).toBe(task.title);
    await adminCtx.close();
  });

  test('member can delete only tasks they created', async ({ page }) => {
    apiOnly();
    const api = await apiFor(page);
    const own = await createTaskApi(api, { title: `Member own ${uid()}` });
    expect((await api.del(`/tasks/${own.id}`)).status).toBe(200);
    expect((await api.post(`/tasks/${own.id}/restore`)).status).toBe(200);
  });
});

test.describe('Admin safety rails', () => {
  test.use({ storageState: AUTH.admin });

  test('admin cannot demote or deactivate themselves (no lock-out of the company)', async ({ page }) => {
    apiOnly();
    const api = await apiFor(page);
    const me = (await api.get('/auth/me')).body.user;
    expect((await api.patch(`/users/${me.id}`, { role: 'member' })).status).toBe(400);
    expect((await api.patch(`/users/${me.id}`, { active: false })).status).toBe(400);
  });

  test('weak, common or duplicate credentials are rejected', async ({ page }) => {
    apiOnly();
    const api = await apiFor(page);
    const base = { name: 'New Person', role: 'member' };
    expect((await api.post('/users', { ...base, email: `a${uid()}@a.io`, password: 'short1' })).body.field).toBe('password');
    expect((await api.post('/users', { ...base, email: `a${uid()}@a.io`, password: 'password123' })).body.field).toBe('password');
    expect((await api.post('/users', { ...base, email: `a${uid()}@a.io`, password: 'onlyletterslong' })).body.field).toBe('password');
    expect((await api.post('/users', { ...base, email: 'not-an-email', password: 'GoodPass12345' })).body.field).toBe('email');
    expect((await api.post('/users', { ...base, email: 'admin@asmin.test', password: 'GoodPass12345' })).status).toBe(409);
  });
});

test.describe('Web security', () => {
  test.use({ storageState: AUTH.admin });

  test('CSRF: state-changing request without the token is blocked', async ({ page }) => {
    apiOnly();
    await page.goto('/');
    const r = await page.request.post('/api/tasks', { headers: { 'Content-Type': 'application/json' }, data: { title: 'csrf' } });
    expect(r.status()).toBe(403);
  });

  test('form-encoded and cross-origin requests are blocked', async ({ page }) => {
    apiOnly();
    const { csrf } = await (await page.request.get('/api/auth/me')).json();
    const form = await page.request.post('/api/tasks', { headers: { 'X-CSRF-Token': csrf }, form: { title: 'x' } });
    expect(form.status()).toBe(415);
    const cross = await page.request.post('/api/tasks', { headers: { 'X-CSRF-Token': csrf, 'Content-Type': 'application/json', Origin: 'https://evil.example' }, data: { title: 'x' } });
    expect(cross.status()).toBe(403);
  });

  test('behind an HTTPS proxy: same host over https is allowed, a look-alike host is not', async ({ page, baseURL }) => {
    apiOnly();
    const { csrf } = await (await page.request.get('/api/auth/me')).json();
    const host = new URL(baseURL).host;
    const json = { 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' };
    // Positive: the browser says https://, the app behind the proxy sees http://. Same host must pass.
    const ok = await page.request.post('/api/tasks', { headers: { ...json, Origin: `https://${host}` }, data: { title: `proxy-ok ${uid()}` } });
    expect(ok.status()).toBe(201);
    // Negative: a host that only starts or ends like ours, or a malformed Origin, is still blocked.
    for (const bad of [`https://${host}.evil.example`, `https://evil-${host}`, 'not a url']) {
      const r = await page.request.post('/api/tasks', { headers: { ...json, Origin: bad }, data: { title: 'x' } });
      expect(r.status(), bad).toBe(403);
    }
  });

  test('security headers and cookie flags are set', async ({ page }) => {
    apiOnly();
    const res = await page.request.get('/');
    const hd = res.headers();
    expect(hd['content-security-policy']).toContain("default-src 'self'");
    expect(hd['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(hd['x-content-type-options']).toBe('nosniff');
    expect(hd['x-frame-options']).toBe('DENY');
    expect(hd['x-powered-by']).toBeUndefined();
    const login = await page.request.post('/api/auth/login', { data: { email: 'admin@asmin.test', password: 'Office4Tasks!26' } });
    expect(login.status()).toBe(200);
    const cookie = login.headersArray().find((x) => x.name.toLowerCase() === 'set-cookie')?.value;
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    expect((await page.request.get('/api/tasks')).headers()['cache-control']).toBe('no-store');
  });

  test('CSV export neutralises spreadsheet formula injection', async ({ page }) => {
    apiOnly();
    const api = await apiFor(page);
    const t = `=HYPERLINK("http://evil","x") ${uid()}`;
    await createTaskApi(api, { title: t });
    const csv = await (await page.request.get('/api/export/tasks.csv')).text();
    expect(csv).toContain(`"'=HYPERLINK(""http://evil"",""x"") `);
    expect(csv).not.toMatch(/(^|,)"=HYPERLINK/m);
  });

  test('unauthenticated API calls get 401, unknown API routes 404', async ({ browser }) => {
    apiOnly();
    const ctx = await browser.newContext(ANON);
    const page = await ctx.newPage();
    expect((await page.request.get('/api/tasks')).status()).toBe(401);
    expect((await page.request.get('/api/export/tasks.json')).status()).toBe(401);
    expect((await page.request.get('/api/nope')).status()).toBe(404);
    await ctx.close();
  });
});
