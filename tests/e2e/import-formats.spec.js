// Scenario group: importing tasks from old Office files and other formats through the Import page.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AUTH, gotoView } from './helpers.js';

const FX = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'import');
const file = (name, mimeType) => ({ name, mimeType, buffer: fs.readFileSync(path.join(FX, name)) });

test.describe('Import every file type', () => {
  test.use({ storageState: AUTH.admin });

  test('an old Excel (.xls) table maps its columns and imports 3 tasks', async ({ page }) => {
    await gotoView(page, '/import');
    await page.getByTestId('import-file').setInputFiles(file('tasks.xls', 'application/vnd.ms-excel'));
    await expect(page.getByTestId('map-0')).toHaveValue('title');
    await expect(page.getByTestId('map-1')).toHaveValue('due_date');
    await page.getByTestId('import-preview').click();
    await expect(page.getByTestId('import-summary')).toContainText('3 ready');
    // Other screen sizes import the same file at the same time: the duplicate check then offers to skip
    // them. Untick it so this run imports all three.
    const skip = page.getByLabel('Skip tasks that already exist (same title and due date)');
    if (await skip.count()) await skip.uncheck();
    await page.getByTestId('import-commit').click();
    await expect(page.getByTestId('import-result')).toContainText('3 tasks imported');
  });

  for (const [name, type, count] of [['list.doc', 'application/msword', 4], ['plan.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 3]]) {
    test(`${name === 'list.doc' ? 'an old Word (.doc) list' : 'a PowerPoint slide'} becomes ${count} tasks`, async ({ page }) => {
      await gotoView(page, '/import');
      await page.getByTestId('import-file').setInputFiles(file(name, type));
      await page.getByTestId('import-preview').click();
      await expect(page.getByTestId('import-summary')).toContainText(`${count} ready`);
    });
  }

  test('NEGATIVE: a photo and a program file are refused with a clear message', async ({ page }) => {
    await gotoView(page, '/import');
    await page.getByTestId('import-file').setInputFiles({ name: 'whiteboard.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('ffd8ffe000104a464946', 'hex') });
    await expect(page.locator('.import-card .field-error')).toContainText('Photos and scanned images cannot be read');
    await page.getByTestId('import-file').setInputFiles({ name: 'tool.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('MZ') });
    await expect(page.locator('.import-card .field-error')).toContainText('cannot hold a task list');
    await expect(page.getByTestId('import-preview')).toHaveCount(0);
  });
});
