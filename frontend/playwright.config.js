import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

// The layout checks (docs/engineering/dev-and-testing.md "Layout checks"): e2e/ against a built fixtures bundle, so no
// backend is needed. They measure positions and widths; they compare no screenshots.

const port = Number(process.env.LAYOUT_PORT ?? 4179);
// A browser already on the machine; otherwise the one `playwright install chromium` fetched (as CI does).
const installed = '/opt/pw-browsers/chromium';
const executablePath =
  process.env.PLAYWRIGHT_CHROMIUM_PATH || (existsSync(installed) ? installed : undefined);

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // A check that only passes the second time is a broken check.
  retries: 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    browserName: 'chromium',
    // Nothing but this machine can be reached, so no run depends on the network. (The route in e2e/helpers.js refuses
    // the requests; this also stops the connections Chromium opens ahead of them.)
    launchOptions: {
      executablePath,
      args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
    },
    reducedMotion: 'reduce',
    trace: 'off',
  },
  webServer: {
    command: `./node_modules/.bin/vite build --outDir dist-e2e --emptyOutDir && ./node_modules/.bin/vite preview --outDir dist-e2e --host 127.0.0.1 --port ${port} --strictPort --bypass-lock`,
    env: { VITE_FIXTURES: '1' },
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
