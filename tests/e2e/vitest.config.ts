import '../../config/scripts/test-runtime/environment/remove-live-orca-env.mjs'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    env: { ORCA_BACKGROUND_LAUNCH: '1' },
    include: ['tests/e2e/desktop/computer-use/computer-*.e2e.ts'],
    // Why: computer-use E2E files share the real desktop focus, clipboard, and
    // app windows. Parallel files can steal focus from each other.
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000
  }
})
