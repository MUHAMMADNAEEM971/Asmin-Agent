import { test as setup, expect, request } from '@playwright/test';
import fs from 'node:fs';
import { ADMIN, MEMBER, MANAGER, AUTH } from './helpers.js';

setup('create company admin, manager and member accounts', async ({ baseURL }) => {
  fs.mkdirSync('tests/.auth', { recursive: true });
  const admin = await request.newContext({ baseURL });
  const status = await (await admin.get('/api/setup/status')).json();
  expect(status.needsSetup).toBe(true);

  const res = await admin.post('/api/setup', { data: ADMIN });
  expect(res.status()).toBe(201);
  const { csrf } = await res.json();
  for (const u of [{ ...MEMBER, role: 'member' }, { ...MANAGER, role: 'manager' }]) {
    const r = await admin.post('/api/users', { data: u, headers: { 'X-CSRF-Token': csrf } });
    expect(r.status()).toBe(201);
  }
  await admin.storageState({ path: AUTH.admin });

  for (const [u, file] of [[MEMBER, AUTH.member], [MANAGER, AUTH.manager]]) {
    const ctx = await request.newContext({ baseURL });
    const r = await ctx.post('/api/auth/login', { data: { email: u.email, password: u.password } });
    expect(r.status()).toBe(200);
    await ctx.storageState({ path: file });
    await ctx.dispose();
  }
  // Welcome card is per-user local state; tests that need it create fresh users.
  await admin.dispose();
});
