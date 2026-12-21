import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@stablyai/playwright-test'
import {
  attachRepoAndOpenTerminal,
  createRestartSession
} from '../desktop/electron-fixtures/orca-restart'
import { ensureTerminalVisible, waitForSessionReady } from '../desktop/renderer-probes/store'
import { cleanupTestRepository } from '../global-teardown'
import { openNewTabMenu } from '../terminal/layout/terminal-tab-menu'
import { dismissSetupScriptPrompts } from '../workspaces/sidebar/sidebar-setup-prompt'
import { createSeededTestRepo } from '../workspaces/repository-fixtures/seeded-test-repo'
import { installClaudeStubForGolden } from './multi-window/multi-window-bot-golden-setup'

const chat = (page: Page) => page.locator('[data-native-chat-root="true"]:visible')
const viewport = { width: 1200, height: 800 }

async function checkSentMention(page: Page, picture: string, screenshot: string): Promise<void> {
  const row = chat(page)
    .locator('[data-native-chat-message-author="user"]')
    .filter({ hasText: 'Please ask' })
  await expect(row).toContainText('Please ask Nora to review. Typed: @Nora', { timeout: 30_000 })
  const mention = row.locator('[data-orca-mention]')
  await expect(mention).toHaveCount(1)
  await expect(mention).toHaveText('Nora')
  await expect(mention.locator('img')).toHaveAttribute('src', picture)
  await expect(mention.locator('img')).toBeVisible()
  await expect
    .poll(() => mention.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0)
  expect(await mention.evaluate((el) => el.nextSibling?.textContent)).toBe(
    ' to review. Typed: @Nora'
  )
  await chat(page).screenshot({ path: screenshot })
}

test('@golden a picked bot keeps its avatar across send and restart, a typed name stays plain', async (// oxlint-disable-next-line no-empty-pattern -- Owns both launches of the isolated profile.
{}, testInfo) => {
  const repo = createSeededTestRepo({ publishPath: false })
  const dir = mkdtempSync(path.join(os.tmpdir(), 'orca-mention-'))
  const stub = installClaudeStubForGolden(dir)
  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
  const session = createRestartSession(testInfo, {
    [pathKey]: [stub.binDir, process.env[pathKey]].filter(Boolean).join(path.delimiter)
  })
  let app: ElectronApplication | undefined
  try {
    const first = await session.launch()
    app = first.app
    const page = first.page
    await page.setViewportSize(viewport)
    await waitForSessionReady(page)
    await page.evaluate(async (wrapperPath) => {
      await window.__store!.getState().updateSettings({
        uiLanguage: 'en',
        nativeChatProviders: { claude: true, codex: true },
        defaultTuiAgent: 'claude',
        claudeCodeThemeSyncOffer: 'settled',
        agentCmdOverrides: { claude: wrapperPath }
      })
      const created = await window.api.runtime.call({
        method: 'bots.create',
        params: { name: 'Nora', agent: 'claude', avatar: 'mascot:A1', takingOver: true }
      })
      if (!created || typeof created !== 'object' || !('result' in created)) {
        throw new Error(`bots.create failed: ${JSON.stringify(created)}`)
      }
    }, stub.wrapperPath)
    await attachRepoAndOpenTerminal(page, repo)
    await dismissSetupScriptPrompts(page)
    await ensureTerminalVisible(page)
    await openNewTabMenu(page)
    await page
      .getByRole('menuitem', { name: /^Claude\b/i })
      .first()
      .click({ timeout: 15_000 })
    const editor = chat(page).getByRole('textbox')
    await editor.click({ timeout: 30_000 })
    await page.keyboard.type('Please ask @')
    const option = page.getByRole('option').filter({ hasText: 'Nora' })
    await option.click({ timeout: 15_000 })
    const picked = editor.locator('[data-native-chat-bot-mention] img')
    await expect(picked).toBeVisible()
    const picture = await picked.getAttribute('src')
    if (!picture) {
      throw new Error('Picked bot has no picture')
    }
    await page.keyboard.type('to review. Typed: @Nora')
    await page.keyboard.press('Escape')
    await chat(page).getByRole('button', { name: 'Send', exact: true }).click()
    await expect(chat(page).getByText('Stub reply.')).toBeVisible({ timeout: 30_000 })
    await checkSentMention(page, picture, testInfo.outputPath('sent.png'))
    await session.close(app)
    app = undefined
    const second = await session.launch()
    app = second.app
    await second.page.setViewportSize(viewport)
    await waitForSessionReady(second.page)
    await checkSentMention(second.page, picture, testInfo.outputPath('reopened.png'))
  } finally {
    await session.dispose(app)
    cleanupTestRepository(repo)
    rmSync(dir, { recursive: true, force: true })
  }
})
