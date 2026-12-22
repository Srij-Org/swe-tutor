import { defineConfig, devices } from '@playwright/test'

// The browser tests (`make test-ui`): what only a real browser shows, such as the brain, the Graph and real keys.
// tests/ui/serve.py serves them a fresh build over a made-up learner, on a free port, and never your data.
export default defineConfig({
  testDir: 'e2e',
  outputDir: 'node_modules/.tmp/e2e', // a failed test's trace: `pnpm exec playwright show-trace <file>`
  fullyParallel: true,
  timeout: 20_000,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    channel: 'chrome', // the Chrome already on this computer: nothing to download
    viewport: { width: 1440, height: 900 },
    baseURL: `http://127.0.0.1:${process.env.TUTOR_UI_PORT}`, // from the line serve.py prints, below
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'uv run python ../tests/ui/serve.py',
    wait: { stdout: /ready on port (?<tutor_ui_port>\d+)/ },
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 }, // time to clear its temp folder
  },
})
