import { defineConfig } from '@playwright/test'

// End-to-end tests (2026-12-12). They run the real app on a local Vite server in the
// installed Google Chrome, with every /api call answered by the test itself, so no real
// sign-in, data or database is touched.
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 45000,
  retries: 0,
  use: { baseURL: 'http://localhost:5174', channel: 'chrome', headless: true, viewport: { width: 1360, height: 900 } },
  webServer: {
    command: 'node node_modules/vite/bin/vite.js --port 5174 --strictPort',
    url: 'http://localhost:5174/login',
    reuseExistingServer: false,
    timeout: 60000,
  },
})
