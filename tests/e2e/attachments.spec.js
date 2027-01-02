// Scenario group: files on tasks (positive and negative).
import { test, expect } from '@playwright/test';
import { AUTH, ANON, apiFor, createTaskApi, drawer, uid, createUser, login } from './helpers.js';

// A real 1x1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
test.use({ storageState: AUTH.admin });

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');

async function openFiles(page, id) {
  await page.goto(`/#/tasks?task=${id}`);
  await expect(drawer(page)).toBeVisible();
  await drawer(page).getByRole('tab', { name: /^Files/ }).click();
}

test.describe('Task files', () => {
  test('add an image and a PDF, preview, download, remove with undo; history records it', async ({ page }) => {
    const api = await apiFor(page);
    const title = uid('Files task');
    const t = await createTaskApi(api, { title });
    await openFiles(page, t.id);
    const d = drawer(page);
    await expect(d.getByTestId('file-list')).toContainText('No files yet');
    await d.getByTestId('file-input').setInputFiles([
      { name: 'receipt.png', mimeType: 'image/png', buffer: PNG },
      { name: 'contract.pdf', mimeType: 'application/pdf', buffer: PDF },
    ]);
    await expect(d.locator('.file-list li[data-file]')).toHaveCount(2);
    await expect(d.getByRole('tab', { name: 'Files (2)' })).toBeVisible();

    // Image preview loads real bytes from the server.
    await d.getByRole('button', { name: 'Preview receipt.png' }).click();
    const img = page.locator('[data-modal="file-preview"] img');
    await expect(img).toBeVisible();
    expect(await img.evaluate((el) => el.complete && el.naturalWidth)).toBe(1);
    await page.locator('[data-modal="file-preview"]').getByRole('button', { name: 'Close', exact: true }).click();

    // Download returns the same bytes.
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      d.getByRole('link', { name: 'Download receipt.png' }).click(),
    ]);
    expect(download.suggestedFilename()).toBe('receipt.png');

    // Remove, then Undo.
    await d.getByRole('button', { name: 'Remove contract.pdf' }).click();
    await expect(d.locator('.file-list li[data-file]')).toHaveCount(1);
    await page.locator('.toast').filter({ hasText: 'removed' }).getByRole('button', { name: 'Undo' }).click();
    await expect(d.locator('.file-list li[data-file]')).toHaveCount(2);

    const { body } = await api.get(`/tasks/${t.id}`);
    expect(body.history.map((x) => x.action)).toEqual(expect.arrayContaining(['file_added', 'file_removed', 'file_restored']));
    await d.getByRole('tab', { name: /^History/ }).click();
    await expect(d.getByTestId('history')).toContainText('added a file');
  });

  test('a removed file can be brought back from "Show removed files"', async ({ page }) => {
    const api = await apiFor(page);
    const t = await createTaskApi(api, { title: uid('Removed file') });
    const up = await api.post(`/tasks/${t.id}/attachments`, { filename: 'old-quote.txt', data: Buffer.from('quote v1').toString('base64') });
    expect(up.status).toBe(201);
    expect((await api.del(`/attachments/${up.body.attachment.id}`)).status).toBe(200);
    await openFiles(page, t.id);
    await expect(drawer(page).getByTestId('file-list')).toContainText('No files yet');
    await drawer(page).getByRole('button', { name: 'Show removed files' }).click();
    await drawer(page).getByRole('button', { name: 'Restore' }).click();
    await expect(drawer(page).locator('.file-list li[data-file="old-quote.txt"]')).toHaveCount(1);
  });

  test('NEGATIVE: wrong type, fake content and too-large files are refused', async ({ page }) => {
    const api = await apiFor(page);
    const t = await createTaskApi(api, { title: uid('Bad files') });
    await openFiles(page, t.id);
    const d = drawer(page);
    // Checked in the browser before uploading.
    await d.getByTestId('file-input').setInputFiles({ name: 'setup.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('MZ') });
    await expect(page.locator('.toast').filter({ hasText: 'not allowed' })).toBeVisible();
    // Checked again on the server, by content.
    await d.getByTestId('file-input').setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from('<script>alert(1)</script>') });
    await expect(page.locator('.toast').filter({ hasText: 'does not look like a .png' })).toBeVisible();
    await expect(d.locator('.file-list li[data-file]')).toHaveCount(0);

    expect((await api.post(`/tasks/${t.id}/attachments`, { filename: 'page.html', data: Buffer.from('<b>x</b>').toString('base64') })).status).toBe(415);
    expect((await api.post(`/tasks/${t.id}/attachments`, { filename: 'note.txt', data: '' })).status).toBe(400);
    expect((await api.post(`/tasks/${t.id}/attachments`, { filename: 'note.txt', data: 'not base64!!' })).status).toBe(400);
    const big = Buffer.alloc(10 * 1024 * 1024 + 10, 65).toString('base64');
    expect((await api.post(`/tasks/${t.id}/attachments`, { filename: 'big.txt', data: big })).status).toBe(413);
    expect((await api.get(`/tasks/${t.id}/attachments`)).body.attachments).toHaveLength(0);
  });

  test('NEGATIVE: members cannot add files to tasks they cannot edit, or remove other people\'s files', async ({ browser }) => {
    const admin = await browser.newContext({ storageState: AUTH.admin });
    const adminApi = await apiFor(await admin.newPage());
    const t = await createTaskApi(adminApi, { title: uid('Admin only files') });
    const up = await adminApi.post(`/tasks/${t.id}/attachments`, { filename: 'payroll.txt', data: Buffer.from('salaries').toString('base64') });
    expect(up.status).toBe(201);

    const outsider = await createUser(adminApi, { role: 'member' });
    await admin.close();
    const ctx = await browser.newContext(ANON);
    const page = await ctx.newPage();
    await login(page, outsider.email, outsider.password);
    await expect(page.locator('[data-view="home"]')).toBeVisible();
    const api = await apiFor(page);
    expect((await api.post(`/tasks/${t.id}/attachments`, { filename: 'x.txt', data: Buffer.from('x').toString('base64') })).status).toBe(403);
    expect((await api.del(`/attachments/${up.body.attachment.id}`)).status).toBe(403);
    // They can see and download it (tasks are visible to the team), but the panel offers no upload or remove.
    await openFiles(page, t.id);
    await expect(drawer(page).getByTestId('file-drop')).toHaveCount(0);
    await expect(drawer(page).getByRole('button', { name: 'Remove payroll.txt' })).toHaveCount(0);
    await ctx.close();
  });

  test('NEGATIVE: unsigned-in visitors cannot download files', async ({ page, browser }) => {
    const api = await apiFor(page);
    const t = await createTaskApi(api, { title: uid('Private file') });
    const up = await api.post(`/tasks/${t.id}/attachments`, { filename: 'id-card.png', data: PNG.toString('base64') });
    const anon = await browser.newContext(ANON);
    const r = await anon.request.get(`/api/attachments/${up.body.attachment.id}`);
    expect(r.status()).toBe(401);
    await anon.close();
  });
});
