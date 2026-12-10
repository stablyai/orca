import { expect } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'

test.use({ orcaAppExtraArgs: ['--lang=en-US'] })

test('splitting an expanded terminal from its context menu reveals the whole layout', async ({
  orcaPage: page
}) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const terminal = page.locator('.terminal-pane-root:visible')
  const panes = terminal.locator('.pane[data-leaf-id]:visible')
  await expect(panes).toHaveCount(1)
  const choosePaneAction = async (name: string) => {
    await panes
      .last()
      .locator('.xterm')
      .click({
        button: 'right',
        modifiers: process.platform === 'win32' ? ['Control'] : []
      })
    await page.getByRole('menuitem', { name: new RegExp(name) }).click()
  }
  await choosePaneAction('Split Terminal Right')
  await expect(panes).toHaveCount(2)
  await choosePaneAction('Expand Pane')
  await expect(panes).toHaveCount(1)
  await choosePaneAction('Split Terminal Down')
  await expect(terminal.locator('.pane[data-leaf-id]')).toHaveCount(3)
  await expect(panes).toHaveCount(3)
})
