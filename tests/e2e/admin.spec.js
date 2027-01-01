// Scenario group: templates, people management, audit log.
import { test, expect } from '@playwright/test';
import { AUTH, apiFor, uid, drawer, gotoView } from './helpers.js';

test.use({ storageState: AUTH.admin });

test.describe('Templates', () => {
  test('onboarding template creates a task with its full checklist', async ({ page }) => {
    const name = `New Hire ${uid()}`;
    await gotoView(page, '/templates');
    await page.getByTestId('template-onboarding').getByRole('button', { name: 'Use template' }).click();
    const dlg = page.locator('[data-modal="template"]');
    await dlg.getByLabel('Employee name').fill(name);
    await dlg.getByRole('button', { name: 'Create' }).click();
    await expect(drawer(page).getByLabel('Task title')).toHaveValue(`Onboard: ${name}`);
    await expect(drawer(page).getByText('0/9 done')).toBeVisible();
    await expect(drawer(page).getByLabel('Category')).toHaveValue('hr');
  });

  test('NEGATIVE: template needs an employee name', async ({ page }) => {
    await gotoView(page, '/templates');
    await page.getByTestId('template-offboarding').getByRole('button', { name: 'Use template' }).click();
    const dlg = page.locator('[data-modal="template"]');
    await dlg.getByRole('button', { name: 'Create' }).click();
    await expect(dlg.getByText('Please fill this in.')).toBeVisible();
    await expect(drawer(page)).toHaveCount(0);
  });

  test('monthly IT check template is a repeating task', async ({ page }) => {
    await gotoView(page, '/templates');
    await page.getByTestId('template-it_monthly').getByRole('button', { name: 'Use template' }).click();
    await page.locator('[data-modal="template"]').getByRole('button', { name: 'Create' }).click();
    await expect(drawer(page).getByLabel('Repeat')).toHaveValue('monthly');
  });
});

test.describe('People', () => {
  test('add a person, then change role and deactivate / reactivate', async ({ page }) => {
    const id = uid();
    const email = `new.person.${id}@asmin.test`;
    await gotoView(page, '/users');
    await page.locator('[data-view="users"]').getByRole('button', { name: 'Add person' }).click();
    const dlg = page.locator('[data-modal="add-user"]');
    await dlg.getByLabel('Full name').fill(`Person ${id}`);
    await dlg.getByLabel('Work email').fill(email);
    await dlg.getByLabel('Role').selectOption('manager');
    await dlg.getByRole('button', { name: 'New', exact: true }).click();
    await expect(dlg.getByLabel('Temporary password')).not.toHaveValue('');
    await dlg.getByRole('button', { name: 'Add person' }).click();
    // The sign-in details to send them come up next.
    const share = page.locator('[data-modal="share-signin"]');
    await expect(share.getByTestId('share-signin-text')).toContainText(email);
    await share.getByRole('button', { name: 'Done' }).click();
    const userRow = page.locator(`tr[data-user-email="${email}"]`);
    await expect(userRow).toBeVisible();
    await expect(userRow.getByRole('combobox', { name: /^Role for/ })).toHaveValue('manager');

    await userRow.getByRole('combobox', { name: /^Role for/ }).selectOption('member');
    await expect(page.locator('.toast').filter({ hasText: 'is now Employee' })).toBeVisible();

    await userRow.getByRole('button', { name: 'Deactivate' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Deactivate' }).click();
    await expect(userRow).toContainText('Deactivated');
    await userRow.getByRole('button', { name: 'Reactivate' }).click();
    await expect(userRow).toContainText('Active');
  });

  test('NEGATIVE: duplicate email and weak password are shown on the right field', async ({ page }) => {
    await gotoView(page, '/users');
    await page.locator('[data-view="users"]').getByRole('button', { name: 'Add person' }).click();
    const dlg = page.locator('[data-modal="add-user"]');
    await dlg.getByLabel('Full name').fill('Copy Cat');
    await dlg.getByLabel('Work email').fill('admin@asmin.test');
    await dlg.getByLabel('Temporary password').fill('weak');
    await dlg.getByRole('button', { name: 'Add person' }).click();
    await expect(dlg.getByText('at least 10 characters', { exact: false }).first()).toBeVisible();
    await dlg.getByLabel('Temporary password').fill('StrongEnough123');
    await dlg.getByRole('button', { name: 'Add person' }).click();
    await expect(dlg.getByText('already exists')).toBeVisible();
  });

  test('NEGATIVE: admin cannot change their own role from the UI', async ({ page }) => {
    await gotoView(page, '/users');
    await expect(page.locator('tr[data-user-email="admin@asmin.test"]').getByRole('combobox', { name: /^Role for/ })).toBeDisabled();
  });
});

test.describe('Audit log', () => {
  test('records sign-ins and task actions; filter narrows the list', async ({ page }) => {
    const api = await apiFor(page);
    const t = `Audited task ${uid()}`;
    await api.post('/tasks', { title: t });
    await gotoView(page, '/audit');
    const table = page.getByTestId('audit-table');
    await expect(table).toContainText('task.created');
    await page.getByLabel('Filter audit log').selectOption('auth');
    await expect(table.locator('code').first()).toContainText('auth.');
    await expect(table).not.toContainText('task.created');
  });
});
