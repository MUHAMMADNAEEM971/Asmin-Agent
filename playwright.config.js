import { defineConfig, devices } from '@playwright/test';

// Only Chromium ships in this environment, so every device profile
// (including iPhone/iPad sizes and touch) is emulated on Chromium.
const chromiumDevice = (d) => ({ ...d, browserName: 'chromium', defaultBrowserType: 'chromium' });

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  retries: process.env.CI ? 1 : 0,
  timeout: 45_000,
  expect: { timeout: 7_000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: 'http://127.0.0.1:4173',
    trace: 'off',
    screenshot: 'only-on-failure',
    actionTimeout: 10_000,
  },
  webServer: {
    command: 'node --disable-warning=ExperimentalWarning tests/e2e/test-server.mjs',
    url: 'http://127.0.0.1:4173/api/health',
    reuseExistingServer: false,
    timeout: 30_000,
  },
  projects: [
    { name: 'setup', testMatch: /global\.setup\.js/ },
    { name: 'Desktop 1440', dependencies: ['setup'], use: { browserName: 'chromium', viewport: { width: 1440, height: 900 } } },
    { name: 'Laptop 1280', dependencies: ['setup'], use: { browserName: 'chromium', viewport: { width: 1280, height: 720 } } },
    { name: 'Tablet iPad', dependencies: ['setup'], use: chromiumDevice(devices['iPad (gen 7)']) },
    { name: 'Android Pixel 7', dependencies: ['setup'], use: chromiumDevice(devices['Pixel 7']) },
    { name: 'iPhone 14', dependencies: ['setup'], use: chromiumDevice(devices['iPhone 14']) },
    { name: 'iPhone SE (small)', dependencies: ['setup'], use: chromiumDevice(devices['iPhone SE']) },
  ],
});
