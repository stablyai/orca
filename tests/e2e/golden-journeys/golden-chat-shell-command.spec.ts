import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect } from '@stablyai/playwright-test'
import { makePaneKey } from '../../../src/shared/workspace-layout/stable-pane-id'
import { stripAnsiEscapeSequences } from '../../../src/shared/terminal/protocol/escape/ansi-escape-sequences'
import { test } from '../desktop/electron-fixtures/orca-app'
import { ensureTerminalVisible } from '../desktop/renderer-probes/store'
import { waitForActivePanePtyId } from '../terminal/input/terminal'
import {
  getTerminalContent,
  readPaneIdentitySnapshot
} from '../terminal/layout/terminal-pane-identity'
import {
  claudeTranscriptLines,
  enableNativeChatSetting,
  seedClaudeProviderSession,
  toggleTerminalTabToChatView
} from '../agents/session-fixtures/native-chat-transcript-fixture'

test('runs a completed assistant shell block beside the chat @golden', async ({
  orcaPage,
  electronApp,
  testRepoPath
}) => {
  await orcaPage.setViewportSize({ width: 1280, height: 800 })
  await orcaPage.evaluate(() => window.__store?.getState().updateSettings({ uiLanguage: 'en' }))
  await ensureTerminalVisible(orcaPage, 30_000)
  await waitForActivePanePtyId(orcaPage, 30_000)
  const pane = await readPaneIdentitySnapshot(orcaPage)
  const worktreeId = await orcaPage.evaluate(() => window.__store?.getState().activeWorktreeId)
  if (!pane?.activeLeafId || !worktreeId) {
    throw new Error('테스트 작업 폴더 터미널이 없습니다.')
  }
  const sessionId = randomUUID()
  const home = await electronApp.evaluate(({ app }) => app.getPath('home'))
  const directory = join(home, '.claude', 'projects', testRepoPath.replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(directory, { recursive: true })
  const transcriptPath = join(directory, `${sessionId}.jsonl`)
  const powershell = process.platform === 'win32'
  const fence = powershell ? 'powershell' : 'sh'
  const command = powershell
    ? "Write-Output ('ORCA-' + 'RUN-OK'); (Get-Location).Path"
    : "printf '%s%s\\n' ORCA- RUN-OK; pwd"
  const block = [`\`\`\`${fence}`, command, '```'].join('\n')
  writeFileSync(
    transcriptPath,
    claudeTranscriptLines({ sessionId, userText: block, assistantText: block })
  )
  await enableNativeChatSetting(orcaPage)
  await seedClaudeProviderSession(orcaPage, {
    paneKey: makePaneKey(pane.tabId, pane.activeLeafId),
    worktreeId,
    sessionId,
    transcriptPath
  })
  await toggleTerminalTabToChatView(orcaPage, { tabId: pane.tabId, worktreeId })
  const button = orcaPage.getByRole('button', { name: 'Run in terminal', exact: true })
  await expect(button).toHaveCount(1, { timeout: 30_000 })
  await button.click()
  const currentOutput = async () =>
    stripAnsiEscapeSequences(await getTerminalContent(orcaPage, 8000))
      .split(/\r?\n/)
      .map((line) => line.trim())
  const expectOneResult = () =>
    expect
      .poll(async () => (await currentOutput()).filter((line) => line === 'ORCA-RUN-OK').length, {
        timeout: 30_000
      })
      .toBe(1)
  await expectOneResult()
  await expect
    .poll(async () => (await currentOutput()).map((line) => line.toLowerCase()))
    .toContain(testRepoPath.toLowerCase())
  const chat = await button.boundingBox()
  const terminalLeft = await orcaPage.evaluate(() => {
    const id = window.__store?.getState().activeTabId
    return (
      id && window.__paneManagers?.get(id)?.getActivePane()?.container.getBoundingClientRect().left
    )
  })
  expect(terminalLeft).toBeGreaterThan(chat!.x)
  const first = await readPaneIdentitySnapshot(orcaPage)
  if (!first?.tabId) {
    throw new Error('첫 번째 명령을 실행한 터미널 탭을 찾지 못했습니다.')
  }
  await button.click()
  await expect
    .poll(async () => {
      const next = await readPaneIdentitySnapshot(orcaPage)
      return Boolean(next?.tabId && next.tabId !== first.tabId && next.tabId !== pane.tabId)
    })
    .toBe(true)
  await expectOneResult()
  expect(
    await orcaPage.evaluate(
      (id) => window.__store?.getState().groupsByWorktree[id]?.length,
      worktreeId
    )
  ).toBe(2)
})
