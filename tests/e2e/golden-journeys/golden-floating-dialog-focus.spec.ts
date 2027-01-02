import { expect, type Locator } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import { ensureTerminalVisible, waitForSessionReady } from '../desktop/renderer-probes/store'

function shellOutput(shell: Locator): Promise<string> {
  return shell.evaluate((element) => {
    const tabId = element.closest<HTMLElement>('[data-terminal-tab-id]')?.dataset.terminalTabId
    const pane = tabId && window.__paneManagers?.get(tabId)?.getActivePane()
    return (pane && pane.serializeAddon?.serialize()) || ''
  })
}

test('dialog cancellation keeps typing in the last used workspace @golden', async ({
  orcaPage
}) => {
  await orcaPage.setViewportSize({ width: 1599, height: 999 })
  await waitForSessionReady(orcaPage)
  await ensureTerminalVisible(orcaPage)
  await orcaPage.evaluate(async () => {
    const state = window.__store!.getState()
    await state.updateSettings({
      floatingTerminalEnabled: true,
      floatingTerminalTriggerLocation: 'floating-button'
    })
  })
  const panel = orcaPage.locator('[data-floating-terminal-panel]')
  const mainShell = orcaPage.locator('[data-workspace-shell-content] .xterm:visible')
  await orcaPage.getByRole('button', { name: 'Show floating workspace', exact: true }).click()
  await panel.getByRole('button', { name: /^New Terminal/ }).click()
  const floatingShell = panel.locator('.xterm:visible')
  const floatingTab = panel.getByTestId('sortable-tab')
  const menu = orcaPage.getByRole('menu')
  const dialog = orcaPage.locator('[data-slot="dialog-content"]').filter({ visible: true })
  await floatingTab.click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Pin Tab', exact: true }).click()
  await floatingShell.click()
  await orcaPage.locator('[data-orca-status-bar]').click({ position: { x: 800, y: 10 } })
  await expect(orcaPage.locator('body')).toBeFocused()
  await floatingTab.click({ button: 'right' })
  await menu
    .getByRole('menuitem', { name: /^Close(?:\s|$)/ })
    .filter({ hasNotText: 'Others' })
    .click()
  await expect(dialog.getByText('Close pinned tab?', { exact: true })).toBeVisible()
  await orcaPage.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(orcaPage.locator('.xterm-helper-textarea:focus')).toHaveCount(1)
  await orcaPage.keyboard.type('floatingprobe')
  await expect.poll(() => shellOutput(floatingShell)).toContain('floatingprobe')
  expect(await shellOutput(mainShell)).not.toContain('floatingprobe')

  const mainTab = orcaPage.locator(
    '[data-workspace-shell-content] [data-testid="sortable-tab"][data-active="true"]'
  )
  await mainTab.click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Pin Tab', exact: true }).click()
  await mainShell.click({ position: { x: 16, y: 60 } })
  await mainTab.click({ button: 'right' })
  await menu
    .getByRole('menuitem', { name: /^Close(?:\s|$)/ })
    .filter({ hasNotText: 'Others' })
    .click()
  await expect(dialog.getByText('Close pinned tab?', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(orcaPage.locator('.xterm-helper-textarea:focus')).toHaveCount(1)
  await orcaPage.keyboard.type('mainprobe')
  await expect.poll(() => shellOutput(mainShell)).toContain('mainprobe')
  expect(await shellOutput(floatingShell)).not.toContain('mainprobe')
})
