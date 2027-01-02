// Scenario group: approvals and time limits (positive and negative).
import { test, expect } from '@playwright/test';
import { AUTH, ANON, apiFor, createTaskApi, createUser, drawer, login, uid } from './helpers.js';

async function asUser(browser, user) {
  const ctx = await browser.newContext(ANON);
  const page = await ctx.newPage();
  await login(page, user.email, user.password);
  await expect(page.locator('[data-view="home"]')).toBeVisible();
  return { ctx, page, api: await apiFor(page) };
}

async function openTaskById(page, id) {
  await page.goto(`/#/tasks?task=${id}`);
  await expect(drawer(page)).toBeVisible();
}

test.describe('Approvals', () => {
  test('member asks a manager; task cannot be done until approved; manager approves from Home', async ({ browser }) => {
    const admin = await browser.newContext({ storageState: AUTH.admin });
    const adminApi = await apiFor(await admin.newPage());
    const member = await createUser(adminApi, { role: 'member' });
    const manager = await createUser(adminApi, { role: 'manager', name: `Approver ${uid()}` });
    await admin.close();

    const m = await asUser(browser, member);
    const title = uid('Buy 5 laptops');
    const t = await createTaskApi(m.api, { title });
    await openTaskById(m.page, t.id);
    const d = drawer(m.page);
    await d.getByTestId('ask-approval').click();
    const dlg = m.page.locator('[data-modal="ask-approval"]');
    await dlg.locator('select[name="approver_id"]').selectOption(String(manager.id));
    await dlg.locator('textarea[name="note"]').fill('Total $4,200 for new joiners');
    await dlg.getByRole('button', { name: 'Send request' }).click();
    await expect(d.getByTestId('approval-card')).toContainText(`Waiting for approval from ${manager.name}`);

    // Marking done is refused while waiting.
    const res = await m.api.patch(`/tasks/${t.id}`, { status: 'done', version: (await m.api.get(`/tasks/${t.id}`)).body.task.version });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('Waiting for approval');
    await m.page.goto('/#/tasks');
    const row = m.page.locator('[data-testid="task-row"]').filter({ hasText: title });
    await expect(row.getByTestId('approval-chip')).toBeVisible();

    // Manager sees it on Home and approves.
    const g = await asUser(browser, manager);
    const inbox = g.page.getByTestId('approvals-inbox');
    await expect(inbox).toContainText(title);
    await inbox.locator('li').filter({ hasText: title }).click();
    await expect(drawer(g.page).getByTestId('approval-card')).toContainText('Total $4,200');
    await drawer(g.page).getByTestId('approve').click();
    await g.page.locator('[data-modal="decide-approval"] textarea').fill('Go ahead');
    await g.page.locator('[data-modal="decide-approval"]').getByRole('button', { name: 'Approve' }).click();
    await expect(drawer(g.page).getByTestId('approval-card')).toContainText('Approved');
    await g.ctx.close();

    // Now the member can finish it, and history shows every step.
    await m.page.reload();
    await row.getByRole('checkbox', { name: /^Mark / }).click();
    await expect.poll(async () => (await m.api.get(`/tasks/${t.id}`)).body.task.status).toBe('done');
    const hist = (await m.api.get(`/tasks/${t.id}`)).body.history.map((x) => x.action);
    expect(hist).toEqual(expect.arrayContaining(['approval_requested', 'approval_approved']));
    await m.ctx.close();
  });

  test('a rejection needs a reason; the requester sees it and can ask again', async ({ browser }) => {
    const admin = await browser.newContext({ storageState: AUTH.admin });
    const adminApi = await apiFor(await admin.newPage());
    const t = await createTaskApi(adminApi, { title: uid('Office party budget') });
    const manager = await createUser(adminApi, { role: 'manager' });
    expect((await adminApi.post(`/tasks/${t.id}/approvals`, { approver_id: manager.id, note: '$900' })).status).toBe(201);

    const g = await asUser(browser, manager);
    await openTaskById(g.page, t.id);
    await drawer(g.page).getByTestId('reject').click();
    const dlg = g.page.locator('[data-modal="decide-approval"]');
    await dlg.getByRole('button', { name: 'Reject' }).click();
    await expect(dlg.getByText('Please say why')).toBeVisible();
    await dlg.locator('textarea').fill('Over budget: get a second quote');
    await dlg.getByRole('button', { name: 'Reject' }).click();
    await expect(drawer(g.page).getByTestId('approval-card')).toContainText('Rejected');
    await g.ctx.close();

    const page = await admin.newPage();
    await openTaskById(page, t.id);
    await expect(drawer(page).getByTestId('approval-card')).toContainText('Over budget');
    await expect(drawer(page).getByTestId('ask-approval')).toHaveText(/Ask again/);
    await admin.close();
  });

  test('NEGATIVE: no self-approval, members cannot approve, no double requests, only the named approver decides', async ({ browser }) => {
    const admin = await browser.newContext({ storageState: AUTH.admin });
    const adminApi = await apiFor(await admin.newPage());
    const member = await createUser(adminApi, { role: 'member' });
    const other = await createUser(adminApi, { role: 'member' });
    const managerA = await createUser(adminApi, { role: 'manager' });
    const managerB = await createUser(adminApi, { role: 'manager' });
    const me = (await adminApi.get('/auth/me')).body.user;
    await admin.close();

    const m = await asUser(browser, member);
    const t = await createTaskApi(m.api, { title: uid('Access request') });
    expect((await m.api.post(`/tasks/${t.id}/approvals`, { approver_id: other.id })).status).toBe(400); // a member cannot approve
    expect((await m.api.post(`/tasks/${t.id}/approvals`, { approver_id: 999999 })).status).toBe(400);
    const ok = await m.api.post(`/tasks/${t.id}/approvals`, { approver_id: managerA.id });
    expect(ok.status).toBe(201);
    expect((await m.api.post(`/tasks/${t.id}/approvals`, { approver_id: managerB.id })).status).toBe(409);
    expect((await m.api.post(`/approvals/${ok.body.approval.id}/decide`, { decision: 'approved' })).status).toBe(403);
    expect((await m.api.post(`/approvals/${ok.body.approval.id}/decide`, { decision: 'maybe' })).status).toBe(400);
    await m.ctx.close();

    const b = await asUser(browser, managerB);
    expect((await b.api.post(`/approvals/${ok.body.approval.id}/decide`, { decision: 'approved' })).status).toBe(403); // not the named approver
    // A manager cannot approve their own request.
    const own = await createTaskApi(b.api, { title: uid('Own request') });
    expect((await b.api.post(`/tasks/${own.id}/approvals`, { approver_id: managerB.id })).status).toBe(400);
    await b.ctx.close();

    const o = await asUser(browser, other);
    expect((await o.api.post(`/tasks/${t.id}/approvals`, { approver_id: managerA.id })).status).toBe(403); // cannot edit the task
    expect((await o.api.post(`/approvals/${ok.body.approval.id}/cancel`)).status).toBe(403);
    expect((await o.api.get('/approvals?view=all')).status).toBe(403);
    await o.ctx.close();
    expect(me.role).toBe('admin');
  });
});

test.describe('Time limits', () => {
  test.use({ storageState: AUTH.admin });

  test('set "start within" and "finish within" in the form; status shows and updates when work starts', async ({ page }) => {
    const api = await apiFor(page);
    const t = await createTaskApi(api, { title: uid('Reset VPN password') });
    await openTaskById(page, t.id);
    const d = drawer(page);
    await d.locator('select[name="sla_start_minutes"]').selectOption('60');
    await d.locator('select[name="sla_done_minutes"]').selectOption('1440');
    await d.getByTestId('save-task').click();
    await expect(d.getByTestId('sla-status')).toContainText('Start within');
    await expect(d.getByTestId('sla-status')).toContainText('Finish within');
    let task = (await api.get(`/tasks/${t.id}`)).body.task;
    expect([task.sla_start_minutes, task.sla_done_minutes]).toEqual([60, 1440]);

    expect((await api.patch(`/tasks/${t.id}`, { status: 'in_progress', version: task.version })).status).toBe(200);
    task = (await api.get(`/tasks/${t.id}`)).body.task;
    expect(task.started_at).toBeGreaterThan(0);
    expect(task.sla.find((e) => e.kind === 'start').state).toBe('met');
    // Not late, so the "past a time limit" filter does not list it.
    const late = (await api.get('/tasks?flag=late')).body;
    expect((late.tasks ?? late).some((x) => x.id === t.id)).toBe(false);
  });

  test('NEGATIVE: start limit longer than finish limit, and out-of-range values, are refused', async ({ page }) => {
    const api = await apiFor(page);
    expect((await api.post('/tasks', { title: uid('Bad limits'), sla_start_minutes: 2880, sla_done_minutes: 60 })).status).toBe(400);
    expect((await api.post('/tasks', { title: uid('Bad limits'), sla_done_minutes: 2 })).status).toBe(400);
    expect((await api.post('/tasks', { title: uid('Bad limits'), sla_done_minutes: 'soon' })).status).toBe(400);
    const t = await createTaskApi(api, { title: uid('Form limits') });
    await openTaskById(page, t.id);
    const d = drawer(page);
    await d.locator('select[name="sla_start_minutes"]').selectOption('10080');
    await d.locator('select[name="sla_done_minutes"]').selectOption('60');
    await d.getByTestId('save-task').click();
    await expect(page.getByText('"Start within" must not be longer than "Finish within".').first()).toBeVisible();
    expect((await api.get(`/tasks/${t.id}`)).body.task.sla_start_minutes).toBeNull();
  });
});
