import { defineConfig } from 'vitest/config'

// Each test file starts its own daemon on free ports in its own temp HOME, so files can run in parallel;
// within a file tests share that daemon and run in order.
export default defineConfig({
  test: {
    include: ['tests/**/*.e2e.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    pool: 'forks',
    maxWorkers: 4,
  },
})
