import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Page } from '@stablyai/playwright-test'
import { test } from './desktop/electron-fixtures/orca-app'
import {
  ensureTerminalVisible,
  waitForActiveWorktree,
  waitForSessionReady
} from './desktop/renderer-probes/store'
import { waitForActivePaneHookDescriptor } from './terminal/input/terminal-active-pane'
import { waitForActiveTerminalManager } from './terminal/layout/terminal-pane-operations'
import {
  claudeTranscriptLines,
  toggleTerminalTabToChatView
} from './agents/session-fixtures/native-chat-transcript-fixture'

const closedTitle = 'Closed reference history source'
const closedAnswer = 'Only the archived source contains this sentence.'

function seedClosedConversation(home: string): void {
  const id = randomUUID()
  const directory = join(home, '.claude', 'projects', '-reference-closed-e2e')
  mkdirSync(directory, { recursive: true })
  writeFileSync(
    join(directory, `${id}.jsonl`),
    claudeTranscriptLines({ sessionId: id, userText: closedTitle, assistantText: closedAnswer })
  )
}

async function referenceClosedConversation(
  orcaPage: Page,
  existingPills: number,
  capture?: (name: string, menuOpen?: boolean) => Promise<void>
): Promise<void> {
  const root = orcaPage.locator('[data-native-chat-root="true"]')
  const input = root.getByRole('textbox').last()
  const pills = root.locator('[data-native-chat-conversation-reference]')
  const tabIds = () =>
    orcaPage.evaluate(() =>
      Object.values(window.__store?.getState().unifiedTabsByWorktree ?? {})
        .flat()
        .map((tab) => tab.id)
    )
  const initialTabs = await tabIds()
  await expect(root.getByText(closedAnswer, { exact: true })).toHaveCount(0)
  await orcaPage.evaluate(() => window.__store?.getState().showAiVaultSearch())
  await orcaPage.getByRole('radio', { name: 'All', exact: true }).click()
  await orcaPage.getByRole('textbox', { name: 'Search sessions', exact: true }).fill(closedTitle)
  const row = orcaPage
    .locator('[class~="group/session-row"]')
    .filter({ hasText: closedTitle })
    .first()
  await expect(row).toBeVisible({ timeout: 30_000 })
  await row.click({ button: 'right' })
  await capture?.('04-right-reference-menu', true)
  await expect(
    orcaPage.getByRole('menuitem', { name: 'Copy conversation reference', exact: true })
  ).toBeVisible()
  await orcaPage.getByRole('menuitem', { name: 'Reference conversation', exact: true }).click()
  await expect(pills).toHaveCount(existingPills + 1)
  await capture?.('05-right-reference-inserted')
  await row.getByTestId('ai-vault-session-more-actions').click()
  await capture?.('06-right-overflow-reference-menu', true)
  await orcaPage.getByRole('menuitem', { name: 'Reference conversation', exact: true }).click()
  await expect(pills).toHaveCount(existingPills + 2)
  await row
    .getByText(closedTitle, { exact: true })
    .dragTo(input, { sourcePosition: { x: 12, y: 8 } })
  await expect(pills).toHaveCount(existingPills + 3)
  await pills.filter({ hasText: closedTitle }).first().click()
  await expect(orcaPage.getByRole('dialog')).toContainText(closedAnswer)
  await orcaPage.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
  await expect(root.getByText(closedAnswer, { exact: true })).toHaveCount(0)
  await expect(input.locator('[data-native-chat-conversation-reference]')).toHaveCount(
    existingPills + 3
  )
  expect(await tabIds()).toEqual(initialTabs)
}

test('references a closed conversation in a new empty chat without resuming it', async ({
  orcaPage,
  electronApp
}) => {
  // A cold terminal, a full history scan and the first reader process can exceed two minutes on Windows.
  test.setTimeout(180_000)
  await orcaPage.emulateMedia({ reducedMotion: 'reduce' })
  await waitForSessionReady(orcaPage)
  await electronApp.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.setSize(1440, 960)
    }
  })
  await waitForActiveWorktree(orcaPage)
  await ensureTerminalVisible(orcaPage)
  await waitForActiveTerminalManager(orcaPage, 30_000)
  seedClosedConversation(await electronApp.evaluate(({ app }) => app.getPath('home')))
  const descriptor = await waitForActivePaneHookDescriptor(orcaPage)
  await orcaPage.evaluate(async ({ paneKey, worktreeId }) => {
    const settings = await window.api.settings.set({
      uiLanguage: 'en',
      theme: 'dark',
      nativeChatProviders: { claude: true, codex: true }
    })
    window.__store?.setState({ settings })
    await window.api.aiVault.listSessions({ executionHostScope: 'local', force: true })
    window.__store
      ?.getState()
      .setAgentStatus(
        paneKey,
        { state: 'done', agentType: 'claude', prompt: '' },
        'New destination',
        undefined,
        { worktreeId }
      )
  }, descriptor)
  await toggleTerminalTabToChatView(orcaPage, {
    tabId: descriptor.paneKey.split(':')[0],
    worktreeId: descriptor.worktreeId
  })
  const input = orcaPage.locator('[data-native-chat-root="true"]').getByRole('textbox').last()
  await expect(input).toHaveText('')
  await referenceClosedConversation(orcaPage, 0)
  expect(
    await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every((window) => !window.isVisible() && !window.isFocused())
    )
  ).toBe(true)
})

test('real sidebar and history menus insert readable references without sending or resuming', async ({
  orcaPage,
  electronApp
}, testInfo) => {
  // Cold terminal startup, a real transcript scan and seven CDP captures share this deadline.
  test.setTimeout(180_000)
  await orcaPage.emulateMedia({ reducedMotion: 'reduce' })
  await waitForSessionReady(orcaPage)
  await electronApp.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.setSize(1440, 960)
    }
  })
  await waitForActiveWorktree(orcaPage)
  await ensureTerminalVisible(orcaPage)
  await waitForActiveTerminalManager(orcaPage, 30_000)
  const descriptor = await waitForActivePaneHookDescriptor(orcaPage)
  const [tabId] = descriptor.paneKey.split(':')
  const home = await electronApp.evaluate(({ app }) => app.getPath('home'))
  seedClosedConversation(home)
  const sessionId = randomUUID()
  const sourceTitle = 'Reference menu source conversation'
  const sourceAnswer = 'The saved source answer is read from its real transcript file.'
  const directory = join(home, '.claude', 'projects', '-reference-menu-e2e')
  mkdirSync(directory, { recursive: true })
  const transcriptPath = join(directory, `${sessionId}.jsonl`)
  writeFileSync(
    transcriptPath,
    claudeTranscriptLines({ sessionId, userText: sourceTitle, assistantText: sourceAnswer })
  )
  await orcaPage.evaluate(
    async ({ paneKey, worktreeId, sessionId, transcriptPath, tabId, sourceTitle }) => {
      const settings = await window.api.settings.set({
        nativeChatProviders: { claude: true, codex: true },
        uiLanguage: 'en',
        theme: 'dark'
      })
      const store = window.__store
      if (!store) {
        throw new Error('Store unavailable')
      }
      store.setState({ settings, sidebarOpen: true, agentActivityDisplayMode: 'compact' })
      const state = store.getState()
      state.setAgentStatus(
        paneKey,
        { state: 'done', agentType: 'claude', prompt: sourceTitle },
        'Claude',
        undefined,
        { worktreeId },
        { providerSession: { key: 'session_id', id: sessionId, transcriptPath } }
      )
      const tab = state.unifiedTabsByWorktree[worktreeId]?.find(
        (candidate) => candidate.contentType === 'terminal' && candidate.entityId === tabId
      )
      if (!tab) {
        throw new Error('Terminal unavailable')
      }
      state.toggleTabViewMode(tab.id)
      await window.api.aiVault.listSessions({ executionHostScope: 'local', force: true })
    },
    { ...descriptor, sessionId, transcriptPath, tabId, sourceTitle }
  )
  const root = orcaPage.locator('[data-native-chat-root="true"]')
  await expect(root.getByText(sourceAnswer, { exact: true })).toBeVisible()
  const input = root.getByRole('textbox').last()
  await input.fill('Keep my existing draft. ')
  const cdp = await orcaPage.context().newCDPSession(orcaPage)
  const capture = async (name: string, menuOpen = false): Promise<void> => {
    if (menuOpen) {
      await expect(orcaPage.getByRole('menu')).toHaveCSS('opacity', '1')
    }
    await orcaPage.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    )
    const screenshot = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true
    })
    const path = testInfo.outputPath(`${name}.png`)
    writeFileSync(path, Buffer.from(screenshot.data, 'base64'))
    await testInfo.attach(name, { path, contentType: 'image/png' })
  }
  const initialTabs = await orcaPage.evaluate(
    () => Object.values(window.__store?.getState().unifiedTabsByWorktree ?? {}).flat().length
  )
  const sidebarRow = orcaPage.locator('.compact-agent-row').filter({ hasText: sourceTitle }).first()
  if (!(await sidebarRow.isVisible())) {
    await orcaPage.locator('.compact-agent-summary-button[aria-expanded="false"]').first().click()
  }
  await sidebarRow.click({ button: 'right' })
  await expect(
    orcaPage.getByRole('menuitem', { name: 'Delete Worktree', exact: true })
  ).toHaveCount(0)
  await capture('01-left-reference-menu', true)
  await orcaPage.getByRole('menuitem', { name: 'Reference conversation', exact: true }).click()
  const pills = root.locator('[data-native-chat-conversation-reference]')
  await expect(pills).toHaveCount(1)
  await expect(input).toContainText('Keep my existing draft.')
  await capture('02-left-reference-inserted')
  await pills.first().click()
  await expect(orcaPage.getByRole('dialog')).toContainText(sourceAnswer)
  await capture('03-left-reference-preview')
  await orcaPage.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()

  await referenceClosedConversation(orcaPage, 1, capture)
  await expect(input).toContainText('Keep my existing draft.')
  expect(
    await orcaPage.evaluate(
      () => Object.values(window.__store?.getState().unifiedTabsByWorktree ?? {}).flat().length
    )
  ).toBe(initialTabs)
  await capture('07-right-drag-reference-inserted')
  expect(
    await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every((window) => !window.isVisible() && !window.isFocused())
    )
  ).toBe(true)
})
