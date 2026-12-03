// Structured chats and bots for Hotel E2E, with no real provider: the `claude` command is pointed at
// the repository's stream-json Claude stub (tests/e2e/fixtures/structured-claude-stub.cjs), and chats
// are created through the real `agentSession.create` runtime method, as the fleet gate does. The
// provider is synthetic; the chat sessions, tabs, bots and Hotel are the real app.
import path from 'node:path'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { expect, type Page } from '@stablyai/playwright-test'

/** A `claude` wrapper that runs the stub, logging each launch, and point Orca's chats at it. */
export async function useClaudeStub(page: Page, dir: string): Promise<string> {
  mkdirSync(dir, { recursive: true })
  const script = path.join(process.cwd(), 'tests', 'e2e', 'fixtures', 'structured-claude-stub.cjs')
  const launchLog = path.join(dir, 'launches.jsonl')
  const command = path.join(dir, 'claude')
  const quote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`
  writeFileSync(
    command,
    `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} ${quote(launchLog)} "$@"\n`
  )
  chmodSync(command, 0o755)
  await page.evaluate(async (stub) => {
    await window.__store!.getState().updateSettings({
      nativeChatProviders: { claude: true, codex: true },
      agentCmdOverrides: { claude: stub }
    })
  }, command)
  return launchLog
}

/** Create a structured Claude chat in a workspace with a first message; returns its session id. */
export async function createStructuredChat(
  page: Page,
  worktreeId: string,
  text: string
): Promise<string> {
  return page.evaluate(
    async ({ worktreeId, text }) => {
      const canon = (value: unknown): string =>
        value === null || typeof value !== 'object'
          ? JSON.stringify(value ?? null)
          : Array.isArray(value)
            ? `[${value.map(canon).join(',')}]`
            : `{${Object.entries(value)
                .filter(([, entry]) => entry !== undefined)
                .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
                .map(([key, entry]) => `${JSON.stringify(key)}:${canon(entry)}`)
                .join(',')}}`
      const sha = async (value: string): Promise<string> =>
        [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))]
          .map((byte) => byte.toString(16).padStart(2, '0'))
          .join('')
      const sessionId = crypto.randomUUID()
      const firstMessage = {
        clientMessageId: crypto.randomUUID(),
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
      }
      const fields = { worktree: `id:${worktreeId}`, agent: 'claude', firstMessage }
      const reply = await window.api.runtime.call({
        method: 'agentSession.create',
        params: {
          envelope: {
            sessionId,
            clientOperationId: `${Date.now()}-${crypto.randomUUID().replaceAll('-', '')}`,
            expectedRuntimeFence: null,
            payloadFingerprint: await sha(
              canon({ method: 'agentSession.create', sessionId, fields })
            )
          },
          ...fields
        }
      })
      const result: unknown = reply.ok ? reply.result : null
      const refused =
        typeof result === 'object' && result !== null && 'ok' in result && result.ok === false
      if (!reply.ok || refused) {
        throw new Error(`agentSession.create refused: ${JSON.stringify(reply).slice(0, 400)}`)
      }
      return sessionId
    },
    { worktreeId, text }
  )
}

/** Create a bot through the owner's own `bots.create`; its first chat runs on the stub. */
export async function createBot(page: Page, name: string, avatarColor: string): Promise<string> {
  return page.evaluate(
    async ({ name, avatarColor }) => {
      const reply = await window.api.runtime.call({
        method: 'bots.create',
        params: { name, agent: 'claude', avatarColor }
      })
      const bot: unknown =
        reply.ok &&
        typeof reply.result === 'object' &&
        reply.result !== null &&
        'bot' in reply.result
          ? reply.result.bot
          : null
      const id = typeof bot === 'object' && bot !== null && 'id' in bot ? bot.id : null
      if (typeof id !== 'string') {
        throw new Error(`bots.create refused: ${JSON.stringify(reply).slice(0, 400)}`)
      }
      return id
    },
    { name, avatarColor }
  )
}

/** A new chat for a bot beside its Home Chat, through the owner's own `bots.session.start` (which
 *  reuses an empty chat already open rather than making one more); returns its session id. */
export async function startBotSideChat(page: Page, botId: string): Promise<string> {
  return page.evaluate(async (botId) => {
    const reply = await window.api.runtime.call({
      method: 'bots.session.start',
      params: { botId }
    })
    const result: unknown = reply.ok ? reply.result : null
    const sessionId =
      typeof result === 'object' && result !== null && 'sessionId' in result
        ? result.sessionId
        : null
    if (typeof sessionId !== 'string') {
      throw new Error(`bots.session.start refused: ${JSON.stringify(reply).slice(0, 400)}`)
    }
    return sessionId
  }, botId)
}

/** The chat sessions open as tabs in the workspace that holds `sessionId` (a bot's home). */
export async function chatsBeside(page: Page, sessionId: string): Promise<string[]> {
  return page.evaluate((sessionId) => {
    const tabs = Object.values(window.__store!.getState().unifiedTabsByWorktree).find((list) =>
      list.some((tab) => tab.contentType === 'agent-session' && tab.entityId.includes(sessionId))
    )
    return (tabs ?? [])
      .filter((tab) => tab.contentType === 'agent-session')
      .map((tab) => tab.entityId)
      .sort()
  }, sessionId)
}

/** The chat is what the window shows: its tab is the active one in the tab strip, a chat surface is
 *  visible, and the Hotel is gone. The tab's id is looked up in the store; the rest is the DOM. */
export async function expectChatShown(page: Page, sessionId: string): Promise<void> {
  const tabId = await page.evaluate(
    (id) =>
      Object.values(window.__store!.getState().unifiedTabsByWorktree)
        .flat()
        .find((tab) => tab.contentType === 'agent-session' && tab.entityId.includes(id))?.id ?? '',
    sessionId
  )
  expect(tabId).not.toBe('')
  await expect(page.locator('[data-testid="sortable-tab"][data-active="true"]')).toHaveAttribute(
    'data-tab-id',
    tabId
  )
  await expect(page.locator('[data-native-chat-root="true"]:visible')).toHaveCount(1)
  await expect(page.locator('[data-hotel]')).toHaveCount(0)
}
