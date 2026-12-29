import path from 'node:path'
import { expect } from '@stablyai/playwright-test'
import { test as base } from '../desktop/electron-fixtures/orca-app'
import { waitForSessionReady } from '../desktop/renderer-probes/store'
import { installClaudeStubForGolden } from './multi-window/multi-window-bot-golden-setup'

const test = base.extend<{ stub: ReturnType<typeof installClaudeStubForGolden> }>({
  // oxlint-disable-next-line no-empty-pattern -- the stub needs only the test output directory
  stub: async ({}, provide, testInfo) => {
    await provide(installClaudeStubForGolden(testInfo.outputPath('agent')))
  },
  orcaAppExtraEnv: async ({ stub }, provide) => {
    await provide({ PATH: `${stub.binDir}${path.delimiter}${process.env.PATH ?? ''}` })
  }
})

test('@golden an outside click does not discard a pending bot folder move', async ({
  orcaPage: page,
  stub
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await waitForSessionReady(page)
  await page.evaluate(async (claude) => {
    await window.__store!.getState().updateSettings({
      showBotsSection: true,
      agentCmdOverrides: { claude }
    })
    for (const name of ['Release captain', 'Inbox triage']) {
      const reply = await window.api.runtime.call({
        method: 'bots.create',
        params: { name, agent: 'claude' }
      })
      if (!reply || typeof reply !== 'object' || !('result' in reply)) {
        throw new Error(`Could not create ${name}`)
      }
    }
    const key = 'orca.botSidebarFolders.v1'
    const folder = { id: 'ops', name: 'Operations', icon: 'Layers', folded: false, keys: [] }
    localStorage.setItem(key, JSON.stringify({ folders: [folder], loose: [] }))
    window.dispatchEvent(new StorageEvent('storage', { key }))
  }, stub.wrapperPath)

  const folder = page.locator('[data-bot-folder="ops"]')
  const add = folder.getByRole('button', { name: 'Add bots or group chats' })
  const dialog = page.getByRole('dialog')
  const backdrop = page.locator('[data-slot="dialog-overlay"]')
  const outside = () => backdrop.click({ position: { x: 12, y: 80 } })
  await add.click()
  await outside()
  await expect(dialog).toBeHidden()

  await add.click()
  await dialog.getByRole('checkbox', { name: 'Release captain' }).click()
  await dialog.getByRole('checkbox', { name: 'Inbox triage' }).click()
  await outside()
  const move = dialog.getByRole('button', { name: 'Move (2)' })
  await expect(move).toBeEnabled()
  await move.click()

  const moved = page.locator('[data-bot-parent-folder="ops"]')
  await expect(moved.getByText('Release captain', { exact: true })).toBeVisible()
  await expect(moved.getByText('Inbox triage', { exact: true })).toBeVisible()
})
