import { test, expect } from '@playwright/test';
import { AUTH } from './helpers.js';

test.use({ storageState: AUTH.admin });

const vars = (page, names) => page.evaluate((n) => {
  const cs = getComputedStyle(document.documentElement);
  return Object.fromEntries(n.map((k) => [k, cs.getPropertyValue(k).trim().toLowerCase()]));
}, names);

test.describe('Brand colours: Electric blue + Lime', () => {
  test('light mode uses the blue and lime tokens, and the main button is blue with white text', async ({ page }) => {
    await page.goto('/#/home');
    await expect(page.locator('[data-view="home"]')).toBeVisible();
    const v = await vars(page, ['--brand', '--accent', '--accent-text', '--accent-line']);
    expect(v).toEqual({ '--brand': '#2432dd', '--accent': '#abfb4e', '--accent-text': '#3f6c08', '--accent-line': '#5f9e14' });
    const btn = page.locator('.btn-primary').first();
    await expect(btn).toHaveCSS('background-color', 'rgb(36, 50, 221)');
    await expect(btn).toHaveCSS('color', 'rgb(255, 255, 255)');
  });

  test('NEGATIVE: the old indigo/amber colours are gone and bright lime is never used as text on white', async ({ page }) => {
    await page.goto('/#/tasks');
    await expect(page.locator('[data-view="tasks"]')).toBeVisible();
    const found = await page.evaluate(() => {
      const bad = [];
      for (const el of document.querySelectorAll('body *')) {
        const cs = getComputedStyle(el);
        for (const c of [cs.color, cs.backgroundColor, cs.borderLeftColor]) {
          if (c === 'rgb(67, 56, 202)' || c === 'rgb(245, 158, 11)') bad.push(`${el.className}: ${c}`);
        }
        if (cs.color === 'rgb(171, 251, 78)' && el.textContent.trim()) bad.push(`lime text: ${el.className}`);
      }
      return bad.slice(0, 5);
    });
    expect(found).toEqual([]);
  });

  test('dark mode has its own lighter steps, and the welcome banner stays deep blue with white text', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.addInitScript(() => localStorage.setItem('opsly:theme', 'dark'));
    await page.goto('/#/home');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    const v = await vars(page, ['--brand', '--accent']);
    expect(v).toEqual({ '--brand': '#8c94ff', '--accent': '#b5fc5f' });
    const css = await page.evaluate(() => {
      const d = document.createElement('div'); d.className = 'welcome'; document.body.append(d);
      const cs = getComputedStyle(d); const r = { bg: cs.backgroundImage, color: cs.color }; d.remove(); return r;
    });
    expect(css.bg).toContain('rgb(36, 50, 221)');
    expect(css.color).toBe('rgb(255, 255, 255)');
  });
});

test.describe('New releases reach browsers without a hard refresh', () => {
  test('styles, scripts, icon and manifest tell caches to check for a new copy', async ({ page }) => {
    test.skip(test.info().project.name !== 'Desktop 1440', 'HTTP header check; one device is enough');
    for (const url of ['/', '/css/app.css', '/js/main.js', '/js/views/home.js', '/icons/icon.svg', '/manifest.webmanifest']) {
      const res = await page.request.get(url);
      expect(res.status(), url).toBe(200);
      expect(res.headers()['cache-control'], url).toBe('no-cache');
      expect(res.headers()['etag'], url).toBeTruthy();
    }
    // An unchanged file is answered cheaply with 304, so checking costs almost nothing.
    const first = await page.request.get('/css/app.css');
    const again = await page.request.get('/css/app.css', { headers: { 'If-None-Match': first.headers()['etag'] } });
    expect(again.status()).toBe(304);
  });

  test('NEGATIVE: private data is still never cached at all', async ({ page }) => {
    test.skip(test.info().project.name !== 'Desktop 1440', 'HTTP header check; one device is enough');
    expect((await page.request.get('/api/tasks')).headers()['cache-control']).toBe('no-store');
    expect((await page.request.get('/api/auth/me')).headers()['cache-control']).toBe('no-store');
  });
});

test.describe('Install as an app (phone, tablet, laptop)', () => {
  test('the manifest has PNG icons that load, a maskable icon and an iPhone home-screen icon', async ({ page }) => {
    await page.goto('/');
    const href = await page.locator('link[rel="manifest"]').getAttribute('href');
    const manifest = await (await page.request.get(href)).json();
    expect(manifest.display).toBe('standalone');
    expect(manifest.short_name).toBe('Opsly');
    const sizes = manifest.icons.filter((i) => i.type === 'image/png').map((i) => `${i.sizes}:${i.purpose}`);
    expect(sizes).toEqual(expect.arrayContaining(['192x192:any', '512x512:any', '512x512:maskable']));
    for (const icon of manifest.icons) {
      const res = await page.request.get(icon.src);
      expect(res.status(), icon.src).toBe(200);
      expect(res.headers()['content-type']).toContain(icon.type);
    }
    const apple = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href');
    const res = await page.request.get(apple);
    expect(res.headers()['content-type']).toBe('image/png'); // iPhones ignore SVG home-screen icons
    expect((await res.body()).subarray(1, 4).toString()).toBe('PNG');
  });

  test('NEGATIVE: a missing icon is a 404, not the app page', async ({ page }) => {
    const res = await page.request.get('/icons/does-not-exist.png');
    expect(res.status()).toBe(404);
  });
});
