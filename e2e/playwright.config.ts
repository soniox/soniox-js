import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT ?? 4310);

/**
 * Browser tests of @soniox/client. See e2e/README.md.
 *
 * - Projects chromium, firefox and webkit: the hermetic tier, against the mock server in e2e/server.
 * - Project live: the live tier, against the real Omnio, run only on demand.
 */
export default defineConfig({
  testDir: '.',
  outputDir: '../test-results/e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // Audio timing on a shared runner can stall once; a second failure is real.
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `npx tsx e2e/server/mock-omnio.ts`,
    cwd: '..',
    env: { PORT: String(PORT) },
    url: `http://localhost:${PORT}/harness.js`,
    reuseExistingServer: !process.env.CI,
    stdout: 'ignore',
  },
  projects: [
    {
      name: 'chromium',
      testMatch: 'tests/*.e2e.ts',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] },
      },
    },
    {
      name: 'firefox',
      testMatch: 'tests/*.e2e.ts',
      use: {
        ...devices['Desktop Firefox'],
        launchOptions: {
          firefoxUserPrefs: { 'media.autoplay.default': 0, 'media.autoplay.blocking_policy': 0 },
        },
      },
    },
    {
      name: 'webkit',
      testMatch: 'tests/*.e2e.ts',
      use: { ...devices['Desktop Safari'] },
    },
    {
      name: 'live',
      testMatch: 'live/*.live.ts',
      timeout: 120_000,
      retries: 0,
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] },
      },
    },
  ],
});
