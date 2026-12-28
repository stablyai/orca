import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { expect } from '@stablyai/playwright-test'
import { test } from './orca-app'

test.skip(
  process.platform !== 'darwin' ||
    Boolean(process.env.CI) ||
    process.env.ORCA_E2E_FOREGROUND === '1' ||
    process.env.ORCA_E2E_FORCE_HEADFUL === '1',
  'Hidden local macOS runs only'
)
test.use({ seedTestRepo: false })

// A stock Electron.app makes the contributor's Dock add and drop an icon on every hidden launch.
test('hidden app runs from a bundle macOS keeps out of the Dock', async ({ electronApp }) => {
  const executable = await electronApp.evaluate(({ app }) => app.getPath('exe'))
  const plist = path.resolve(path.dirname(executable), '..', 'Info.plist')
  const uiElement = execFileSync('/usr/bin/plutil', ['-extract', 'LSUIElement', 'raw', plist], {
    encoding: 'utf8'
  })
  expect(uiElement.trim()).toBe('true')
})
