import { defineConfig } from '@playwright/test'

// Layer 1: the Electron app against a test daemon (harness/app.ts). One worker: each spec launches a real app
// window, and parallel windows fight over focus (the daemon follows the focused window).
export default defineConfig({
  testDir: 'app',
  testMatch: '*.app.ts',
  timeout: 90_000,
  workers: 1,
  reporter: [['list']],
  snapshotPathTemplate: '{testDir}/baselines/{arg}{ext}',
  expect: { toHaveScreenshot: { maxDiffPixelRatio: 0.02, animations: 'disabled' } },
  outputDir: 'test-results',
})
