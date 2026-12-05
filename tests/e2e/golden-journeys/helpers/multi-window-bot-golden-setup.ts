import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, type Page } from '@stablyai/playwright-test'
import { folderWorkspaceKey } from '../../../../src/shared/workspace/identity/workspace-scope'
import { ensureTerminalAndTypeMarker } from './multi-window-golden-terminal-probes'
import { readShellPidInTerminal } from './multi-window-pane-move-probes'

/** Write an executable `claude` wrapper around structured-claude-stub.cjs inside `rootDir`. */
export function installClaudeStubForGolden(rootDir: string): {
  readonly binDir: string
  readonly wrapperPath: string
  readonly launchLogPath: string
} {
  const binDir = path.join(rootDir, 'stub-bin')
  mkdirSync(binDir, { recursive: true })
  const stubPath = path.join(
    process.cwd(),
    'tests',
    'e2e',
    'fixtures',
    'structured-claude-stub.cjs'
  )
  const launchLogPath = path.join(rootDir, 'claude-stub-launches.jsonl')
  if (process.platform === 'win32') {
    const wrapperPath = path.join(binDir, 'claude.cmd')
    writeFileSync(
      wrapperPath,
      `@echo off\r\n"${process.execPath}" "${stubPath}" "${launchLogPath}" %*\r\n`
    )
    return { binDir, wrapperPath, launchLogPath }
  }
  const wrapperPath = path.join(binDir, 'claude')
  writeFileSync(
    wrapperPath,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(stubPath)} ${JSON.stringify(launchLogPath)} "$@"\n`
  )
  chmodSync(wrapperPath, 0o755)
  return { binDir, wrapperPath, launchLogPath }
}

export type SeededBotJourneyFixture = {
  readonly botName: string
  readonly botId: string
  readonly botHomeKey: string
  readonly homeSessionId: string
  readonly homeUnifiedTabId: string
  readonly sideSessionId: string
  readonly sideUnifiedTabId: string
  readonly sidePromptMarker: string
  readonly workerName: string
  readonly workerId: string
  readonly workerTerminal: { readonly tabId: string; readonly ptyId: string }
  readonly workerShellPid: string
  readonly mainTerminal: { readonly tabId: string; readonly ptyId: string }
}

async function waitForBotChatUnifiedTab(
  page: Page,
  homeKey: string,
  sessionId: string,
  label: string
): Promise<string> {
  let tabId = ''
  await expect
    .poll(
      async () => {
        tabId = await page.evaluate(
          ({ key, sid }) => {
            const tabs = window.__store?.getState().unifiedTabsByWorktree[key] ?? []
            return (
              tabs.find((entry) => entry.contentType === 'agent-session' && entry.entityId === sid)
                ?.id ?? ''
            )
          },
          { key: homeKey, sid: sessionId }
        )
        return tabId
      },
      { timeout: 25_000, message: `${label} unified tab never appeared` }
    )
    .not.toBe('')
  return tabId
}

export async function activateBotHomeChatTab(
  page: Page,
  homeKey: string,
  tabId: string
): Promise<void> {
  await page.evaluate(
    ({ key, targetTabId }) => {
      const store = window.__store!.getState()
      store.setActiveView('terminal')
      store.setActiveWorktree(key)
      store.activateTab(targetTabId, { worktreeId: key })
    },
    { key: homeKey, targetTabId: tabId }
  )
}

/** Seed a bot with Home Chat, a populated side chat, a running worker terminal, and a main terminal. */
export async function seedBotWithChatsAndWorker(
  mainPage: Page,
  repoId: string,
  mainWt: string
): Promise<SeededBotJourneyFixture> {
  const botName = 'Golden bot'
  const createdBot = await mainPage.evaluate(async (name) => {
    const response = await window.api.runtime.call({
      method: 'bots.create',
      params: { name, agent: 'claude' }
    })
    const raw =
      response && typeof response === 'object' && 'result' in response ? response.result : null
    const rawBot = raw && typeof raw === 'object' && 'bot' in raw ? raw.bot : null
    if (
      !rawBot ||
      typeof rawBot !== 'object' ||
      !('id' in rawBot) ||
      !('name' in rawBot) ||
      !('folderWorkspaceId' in rawBot) ||
      typeof rawBot.id !== 'string' ||
      typeof rawBot.name !== 'string' ||
      typeof rawBot.folderWorkspaceId !== 'string'
    ) {
      throw new Error(`bots.create failed: ${JSON.stringify(response)}`)
    }
    return { id: rawBot.id, name: rawBot.name, folderWorkspaceId: rawBot.folderWorkspaceId }
  }, botName)
  const botId = createdBot.id
  const botHomeKey = folderWorkspaceKey(createdBot.folderWorkspaceId)

  let homeSessionId = ''
  await expect
    .poll(
      async () => {
        homeSessionId = await mainPage.evaluate(async (id) => {
          const response = await window.api.runtime.call({ method: 'bots.list' })
          const raw =
            response && typeof response === 'object' && 'result' in response
              ? response.result
              : null
          const bots =
            raw && typeof raw === 'object' && 'bots' in raw && Array.isArray(raw.bots)
              ? raw.bots
              : []
          const matched = bots.find(
            (entry): entry is { id: string; chatSessionId?: string | null } =>
              Boolean(entry && typeof entry === 'object' && 'id' in entry && entry.id === id)
          )
          return typeof matched?.chatSessionId === 'string' ? matched.chatSessionId : ''
        }, botId)
        return homeSessionId
      },
      { timeout: 30_000, message: 'Bot Home Chat session id never populated' }
    )
    .not.toBe('')

  const homeUnifiedTabId = await waitForBotChatUnifiedTab(
    mainPage,
    botHomeKey,
    homeSessionId,
    'Bot Home Chat'
  )

  const sideSessionId = await mainPage.evaluate(async (id) => {
    const started = await window.api.runtime.call({
      method: 'bots.session.start',
      params: { botId: id, agent: 'claude' }
    })
    const raw =
      started && typeof started === 'object' && 'result' in started ? started.result : null
    const sid =
      raw && typeof raw === 'object' && 'sessionId' in raw && typeof raw.sessionId === 'string'
        ? raw.sessionId
        : ''
    if (!sid) {
      throw new Error(`bots.session.start failed: ${JSON.stringify(started)}`)
    }
    await window.api.runtime.call({
      method: 'bots.chats.open',
      params: { bot: id, chatId: sid, focus: true }
    })
    return sid
  }, botId)

  const sideUnifiedTabId = await waitForBotChatUnifiedTab(
    mainPage,
    botHomeKey,
    sideSessionId,
    'Bot side chat'
  )
  await activateBotHomeChatTab(mainPage, botHomeKey, sideUnifiedTabId)
  const sidePromptMarker = 'golden-side-chat-ping'
  const mainSideChat = mainPage.locator('[data-native-chat-root="true"]:visible').first()
  await expect(mainSideChat).toBeVisible({ timeout: 30_000 })
  await mainSideChat.getByRole('textbox').click()
  await mainPage.keyboard.type(sidePromptMarker)
  await mainSideChat.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(mainSideChat.getByText('Stub reply.').first()).toBeVisible({ timeout: 30_000 })

  await activateBotHomeChatTab(mainPage, botHomeKey, homeUnifiedTabId)

  const workerName = 'mw-bot-worker-1'
  const workerId = await mainPage.evaluate(
    async ({ repo, homeKey, name }) => {
      const created = await window.api.worktrees.create({
        repoId: repo,
        name,
        parentWorkspace: homeKey,
        setupDecision: 'skip'
      })
      await window.__store!.getState().fetchWorktrees(repo)
      return created.worktree.id
    },
    { repo: repoId, homeKey: botHomeKey, name: workerName }
  )

  const workerTerminal = await ensureTerminalAndTypeMarker(mainPage, workerId, 'mw-bot-w0', '-ok')
  const workerShellPid = await readShellPidInTerminal(
    mainPage,
    workerTerminal.ptyId,
    'MW_BOT_WORKER_INIT'
  )
  const mainTerminal = await ensureTerminalAndTypeMarker(mainPage, mainWt, 'mw-bot-main', '-ok')

  return {
    botName,
    botId,
    botHomeKey,
    homeSessionId,
    homeUnifiedTabId,
    sideSessionId,
    sideUnifiedTabId,
    sidePromptMarker,
    workerName,
    workerId,
    workerTerminal,
    workerShellPid,
    mainTerminal
  }
}
