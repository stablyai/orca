// Opening a bot thread's chat from its "Open in Orca" link while the chat waits on an approval: the
// pending card must not vanish and come back, and the pane must mount once. Synthetic everything: a
// stub agent that raises one inert approval (nothing runs), a made-up thread id, no Slack account.
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Page } from '@stablyai/playwright-test'
import { expect } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import {
  getAllWorktreeIds,
  waitForActiveWorktree,
  waitForSessionReady
} from '../desktop/renderer-probes/store'
import { buildFakeAgentCommandOverride } from './session-fixtures/fake-agent-command-override'
import { createOrcaSessionId } from '../../../src/shared/agent-session/identity/orca-session-address'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionCreateFingerprint
} from '../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { structuredAgentSessionMessageSendMutation } from '../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import { structuredAgentSessionStatusPaneKey } from '../../../src/shared/agent-session/view/structured-agent-session-tab'

const BOT_ID = 'e2e-bot'
const THREAD = 'T0E2E/C0E2E:1700000000.000100'
const LINK = `orca://bot/${BOT_ID}?conversation=${encodeURIComponent(`slack:${THREAD}`)}`

const stubDir = mkdtempSync(path.join(os.tmpdir(), 'orca-e2e-approval-stub-'))
const stubWrapper = path.join(stubDir, 'claude')

test.skip(process.platform === 'win32', 'The stub wrapper is a POSIX shell script.')
test.beforeAll(() => {
  const stub = path.join(process.cwd(), 'tests', 'e2e', 'fixtures', 'structured-claude-stub.cjs')
  const log = path.join(stubDir, 'launches.jsonl')
  writeFileSync(
    stubWrapper,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(stub)} ${JSON.stringify(log)} "$@"\n`
  )
  chmodSync(stubWrapper, 0o755)
})
test.afterAll(() => rmSync(stubDir, { recursive: true, force: true }))

async function rpc<T>(page: Page, method: string, params: unknown): Promise<T> {
  const reply = await page.evaluate(
    ({ method, params }) => window.api.runtime.call({ method, params }),
    { method, params }
  )
  if (!reply.ok) {
    throw new Error(`${method}: ${JSON.stringify(reply.error).slice(0, 300)}`)
  }
  return reply.result as T
}

type Tail = {
  ok: boolean
  page: {
    fence?: number
    items: { itemId: string; body: { kind: string; resolution?: { state: string } } }[]
  }
}

async function pendingApprovalId(page: Page, sessionId: string): Promise<string | null> {
  const tail = await rpc<Tail>(page, 'agentSession.history', {
    sessionId,
    direction: 'tail',
    limit: 50
  })
  const row = tail.page.items.find(
    (item) => item.body.kind === 'approval' && item.body.resolution?.state === 'pending'
  )
  return row?.itemId ?? null
}

/** A chat in `worktreeId` whose agent is waiting on one inert approval. */
async function seedWaitingChat(
  page: Page,
  worktreeId: string
): Promise<{ sessionId: string; approvalId: string }> {
  const sessionId = createOrcaSessionId(randomUUID)
  const worktree = `id:${worktreeId}`
  await rpc(page, 'agentSession.create', {
    envelope: {
      sessionId,
      clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
      expectedRuntimeFence: null,
      payloadFingerprint: structuredAgentSessionCreateFingerprint({
        sessionId,
        worktree,
        agent: 'claude'
      })
    },
    worktree,
    agent: 'claude'
  })
  const tail = await rpc<Tail>(page, 'agentSession.history', {
    sessionId,
    direction: 'tail',
    limit: 1
  })
  await rpc(
    page,
    'agentSession.send',
    structuredAgentSessionMessageSendMutation({
      sessionId,
      clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
      expectedRuntimeFence: tail.page.fence ?? 0,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'approval-probe' }] }
    })
  )
  await expect.poll(() => pendingApprovalId(page, sessionId), { timeout: 30_000 }).not.toBeNull()
  const approvalId = await pendingApprovalId(page, sessionId)
  return { sessionId, approvalId: approvalId ?? '' }
}

/** Records every change to the pending card and the chat pane: presence, element identity, mounts. */
async function watchCardAndPane(page: Page): Promise<void> {
  await page.evaluate(() => {
    const ids = new WeakMap<Element, number>()
    let next = 0
    const idOf = (element: Element | null) => {
      if (!element) {
        return null
      }
      if (!ids.has(element)) {
        ids.set(element, ++next)
      }
      return ids.get(element)!
    }
    const events: { at: number; card: number | null; pane: number | null; composer: boolean }[] = []
    let last = ''
    const record = () => {
      const card = idOf(document.querySelector('[data-native-chat-approval-actions]'))
      const pane = idOf(document.querySelector('[data-native-chat-root]'))
      const composer = document.querySelector('[data-native-chat-composer]') !== null
      const key = `${card}|${pane}|${composer}`
      if (key !== last) {
        last = key
        events.push({ at: Math.round(performance.now()), card, pane, composer })
      }
    }
    record()
    new MutationObserver(record).observe(document.body, { childList: true, subtree: true })
    Object.assign(window, { __approvalCardEvents: events })
  })
}

test('opening a waiting chat from its bot thread link keeps the approval card up', async ({
  orcaPage,
  electronApp
}) => {
  await waitForSessionReady(orcaPage)
  const shown = await waitForActiveWorktree(orcaPage)
  const other = (await getAllWorktreeIds(orcaPage)).find((id) => id !== shown)
  expect(other, 'the seeded repo has a second worktree for the chat').toBeTruthy()
  await orcaPage.evaluate(async (override) => {
    await window.__store?.getState().updateSettings({
      nativeChatProviders: { claude: true, codex: true },
      agentCmdOverrides: { claude: override }
    })
  }, buildFakeAgentCommandOverride(stubWrapper))

  // The chat lives in the other worktree and is never shown before the link opens it (a cold open).
  const { sessionId } = await seedWaitingChat(orcaPage, other!)
  await orcaPage.evaluate(
    async ({ worktreeId, link }) => {
      await window.api.worktrees.updateMeta({
        worktreeId,
        updates: { externalConversations: [link] }
      })
    },
    {
      worktreeId: other!,
      link: {
        source: 'slack' as const,
        externalId: THREAD,
        sessionId,
        agent: 'claude' as const,
        paneKey: structuredAgentSessionStatusPaneKey(sessionId),
        bot: { kind: 'bot' as const, botId: BOT_ID },
        title: 'Synthetic thread'
      }
    }
  )
  expect(await waitForActiveWorktree(orcaPage)).toBe(shown)
  await expect(orcaPage.locator('[data-native-chat-approval-actions]')).toHaveCount(0)

  await watchCardAndPane(orcaPage)
  // The OS hands Orca the link; nothing leaves the app.
  await electronApp.evaluate(({ app }, url) => {
    app.emit('open-url', { preventDefault: () => {} }, url)
  }, LINK)

  await expect.poll(() => waitForActiveWorktree(orcaPage)).toBe(other)
  await expect(orcaPage.locator('[data-native-chat-approval-actions]')).toHaveCount(1, {
    timeout: 20_000
  })
  // Long enough for the subscription's opening marker and the host's first answer to land.
  await orcaPage.waitForTimeout(3_000)

  const events = await orcaPage.evaluate(
    () =>
      (
        window as unknown as {
          __approvalCardEvents: { card: number | null; pane: number | null; composer: boolean }[]
        }
      ).__approvalCardEvents
  )
  test.info().annotations.push({ type: 'card-trace', description: JSON.stringify(events) })
  const firstCard = events.findIndex((event) => event.card !== null)
  expect(firstCard, 'the card appeared').toBeGreaterThanOrEqual(0)
  const afterFirst = events.slice(firstCard)
  // Never removed and redrawn: once drawn, the same element stays.
  expect(afterFirst.every((event) => event.card === afterFirst[0]!.card)).toBe(true)
  // One pane for the chat once it opened: no remount.
  const panes = new Set(events.map((event) => event.pane).filter((pane) => pane !== null))
  expect(panes.size).toBe(1)
  expect(afterFirst.at(-1)?.composer).toBe(true)
})
