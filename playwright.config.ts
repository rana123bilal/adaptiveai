import { defineConfig, devices } from '@playwright/test';

// Never reuse a developer's servers. They may be running the live Gemini entry.
const host = '127.0.0.1';
const webPort = 5193;
const apiPort = 8793;
const webOrigin = `http://${host}:${webPort}`;
const apiOrigin = `http://${host}:${apiPort}`;

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: webOrigin,
    // Keep an unhandled auth request from leaving the test browser.
    launchOptions: { args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile-chromium', use: { ...devices['Pixel 7'] } },
  ],
  webServer: [
    {
      cwd: './apps/api',
      // An explicit env file bypasses Wrangler's automatic .dev.vars lookup.
      command:
        `wrangler dev src/index.ts --local --ip ${host} --port ${apiPort} --inspector-port 0` +
        ` --env-file .dev.vars.example --var DEMO_ENABLED:true --var ALLOWED_ORIGINS:${webOrigin}`,
      env: { CLOUDFLARE_INCLUDE_PROCESS_ENV: 'false', WRANGLER_SEND_METRICS: 'false' },
      url: `${apiOrigin}/api/v1/health`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      cwd: './apps/web',
      command: `vite --mode e2e --host ${host} --port ${webPort} --strictPort`,
      env: {
        VITE_API_BASE_URL: '',
        PLAYWRIGHT_MOCK_API_ORIGIN: apiOrigin,
        VITE_SUPABASE_URL: 'https://e2eauth.supabase.co',
        VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_e2e_fixture',
      },
      url: webOrigin,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
