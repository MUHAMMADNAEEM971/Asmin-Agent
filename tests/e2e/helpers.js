import { expect } from '@playwright/test';
import crypto from 'node:crypto';

export const ADMIN = { name: 'Ayesha Admin', email: 'admin@asmin.test', password: 'Office4Tasks!26' };
export const MEMBER = { name: 'Bilal Member', email: 'member@asmin.test', password: 'Blue7Harbor!x' };
export const MANAGER = { name: 'Sara Manager', email: 'manager@asmin.test', password: 'Green9Valley!y' };
export const AUTH = { admin: 'tests/.auth/admin.json', member: 'tests/.auth/member.json', manager: 'tests/.auth/manager.json' };

// A browser window with nobody signed in (overrides any file-level storageState).
export const ANON = { storageState: { cookies: [], origins: [] } };

export const uid = () => crypto.randomBytes(4).toString('hex');
export const isMobile = (page) => (page.viewportSize()?.width ?? 1280) <= 900;

/** API client that shares the page's cookies and sends the CSRF token. */
export async function apiFor(page) {
  const me = await page.request.get('/api/auth/me');
  expect(me.ok(), 'api session should be valid').toBeTruthy();
  const { csrf } = await me.json();
  const headers = { 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' };
  const call = async (method, url, data) => {
    const res = await page.request.fetch(`/api${url}`, { method, headers, data: data === undefined ? undefined : JSON.stringify(data) });
    const text = await res.text();
    return { status: res.status(), body: text ? JSON.parse(text) : null };
  };
  return {
    get: (u) => call('GET', u),
    post: (u, d = {}) => call('POST', u, d),
    patch: (u, d = {}) => call('PATCH', u, d),
    put: (u, d = {}) => call('PUT', u, d),
    del: (u, d = {}) => call('DELETE', u, d),
  };
}

/** Admin creates a fresh user (isolates tests that log out, lock or change passwords). */
export async function createUser(adminApi, { role = 'member', name } = {}) {
  const id = uid();
  const user = { name: name ?? `Test ${role} ${id}`, email: `${role}.${id}@asmin.test`, password: `Pass${id}word9`, role };
  const res = await adminApi.post('/users', user);
  expect(res.status).toBe(201);
  return { ...user, id: res.body.id };
}

export async function login(page, email, password) {
  await page.goto('/');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

export async function gotoView(page, path) {
  await page.goto(`/#${path}`);
  await expect(page.locator(`[data-view="${path.slice(1)}"]`)).toBeVisible();
  await expect(page.locator('[data-view] .spinner')).toHaveCount(0);
}

/** Add a task through the UI the way a real user would on this device. */
export async function quickAdd(page, text) {
  if (isMobile(page)) {
    await page.getByTestId('fab').click();
    const sheet = page.getByRole('dialog', { name: 'New task' });
    await sheet.getByTestId('quickadd-input').fill(text);
    await sheet.getByTestId('quickadd-submit').click();
    await expect(sheet).toBeHidden();
  } else {
    const input = page.locator('.topbar').getByTestId('quickadd-input');
    await input.fill(text);
    await input.press('Enter');
    await expect(input).toHaveValue('');
  }
  await expect(page.locator('.toast').filter({ hasText: 'Added' }).first()).toBeVisible();
}

export const row = (page, title) => page.getByTestId('task-row').filter({ hasText: title });
export const drawer = (page) => page.getByTestId('task-drawer');

export async function openTask(page, title) {
  await row(page, title).first().locator('.t-title').click();
  await expect(drawer(page)).toBeVisible();
  await expect(drawer(page).locator('input[name="title"]')).toHaveValue(title);
}

export async function createTaskApi(api, data) {
  const res = await api.post('/tasks', data);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
}

export async function dismissToasts(page) {
  await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
}

export function localDate(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
