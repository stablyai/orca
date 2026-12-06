import { defineConfig } from '@playwright/test'

// Mobile page components bundled with the page build and driven in headless Chromium; no server.
// pnpm exec playwright test --config tests/mobile-web/playwright.config.ts
export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  workers: 1,
  use: {
    headless: true,
    reducedMotion: 'reduce',
    trace: 'retain-on-failure'
  }
})
