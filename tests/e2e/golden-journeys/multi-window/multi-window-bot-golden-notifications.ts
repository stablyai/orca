import { randomUUID } from 'node:crypto'
import { expect, type ElectronApplication, type Page } from '@stablyai/playwright-test'
import { createStructuredAgentSessionOperationId } from '../../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { structuredAgentSessionMessageSendMutation } from '../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/structured-agent-session-projection'
import {
  assertNoDuplicateNotifications,
  installBotJourneyMainSpies,
  type RecordedNotificationDispatch
} from './multi-window-bot-golden-spies'

/**
 * Send a real turn to an off-screen bot chat via `agentSession.send`, wait for the owning window
 * to dispatch `notifications:dispatch`, then settle briefly to catch any duplicate from other windows.
 */
export async function triggerOffscreenBotChatNotification(args: {
  readonly app: ElectronApplication
  readonly rpcPage: Page
  readonly sessionId: string
  readonly expectedOwnerWindowKey: string
  readonly promptText: string
  readonly stepLabel: string
}): Promise<RecordedNotificationDispatch> {
  await installBotJourneyMainSpies(args.app)
  const expectedPaneKey = chatPaneKey(args.sessionId)
  const beforeState = await args.app.evaluate(() => ({
    spyInstalled: Boolean(globalThis.__mwBotGoldenSpy?.wrappedNotificationHandler),
    count: globalThis.__mwBotGoldenSpy?.notifications.length ?? 0
  }))
  expect(
    beforeState.spyInstalled,
    `notifications:dispatch spy not installed at "${args.stepLabel}"`
  ).toBe(true)

  const fence = await args.rpcPage.evaluate(async (sid) => {
    const res = await window.api.runtime.call({
      method: 'agentSession.history',
      params: { sessionId: sid, direction: 'tail', limit: 1 }
    })
    const raw = res && typeof res === 'object' && 'result' in res ? res.result : null
    const page = raw && typeof raw === 'object' && 'page' in raw ? raw.page : null
    return page && typeof page === 'object' && 'fence' in page && typeof page.fence === 'number'
      ? page.fence
      : null
  }, args.sessionId)

  const mutation = structuredAgentSessionMessageSendMutation({
    sessionId: args.sessionId,
    clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
    expectedRuntimeFence: fence,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: args.promptText }] }
  })
  const sendReply = await args.rpcPage.evaluate(
    (params) => window.api.runtime.call({ method: 'agentSession.send', params }),
    mutation
  )
  const sendInnerOk =
    Boolean(sendReply && typeof sendReply === 'object' && 'ok' in sendReply && sendReply.ok) &&
    Boolean(
      sendReply &&
      typeof sendReply === 'object' &&
      'result' in sendReply &&
      sendReply.result &&
      typeof sendReply.result === 'object' &&
      'ok' in sendReply.result &&
      sendReply.result.ok === true
    )
  expect(
    sendInnerOk,
    `agentSession.send refused at "${args.stepLabel}": ${JSON.stringify(sendReply)}`
  ).toBe(true)

  try {
    await expect
      .poll(
        async () =>
          args.app.evaluate(
            (_electron, { fromIndex, paneKey }) =>
              (globalThis.__mwBotGoldenSpy?.notifications ?? [])
                .slice(fromIndex)
                .filter((entry) => entry.paneKey === paneKey).length,
            { fromIndex: beforeState.count, paneKey: expectedPaneKey }
          ),
        {
          timeout: 30_000,
          message: `Expected bot notification for "${expectedPaneKey}" at "${args.stepLabel}"`
        }
      )
      .toBeGreaterThanOrEqual(1)
  } catch (err) {
    const diag = await args.app.evaluate(() => ({
      spyInstalled: Boolean(globalThis.__mwBotGoldenSpy?.wrappedNotificationHandler),
      notifications: globalThis.__mwBotGoldenSpy?.notifications ?? []
    }))
    const pageDiag = await args.rpcPage.evaluate(
      async ({ sid, paneKey }) => {
        const st = window.__store?.getState()
        const hist = await window.api.runtime
          .call({
            method: 'agentSession.history',
            params: { sessionId: sid, direction: 'tail', limit: 3 }
          })
          .catch((e) => String(e))
        return {
          windowKey: window.api?.ownership?.windowKey ?? 'main',
          activeWorktreeId: st?.activeWorktreeId ?? null,
          status: st?.agentStatusByPaneKey?.get(paneKey) ?? null,
          tabCountByWs: Object.fromEntries(
            Object.entries(st?.unifiedTabsByWorktree ?? {}).map(([k, v]) => [
              k,
              v.map((t) => ({ id: t.id, type: t.contentType, entity: t.entityId }))
            ])
          ),
          hist
        }
      },
      { sid: args.sessionId, paneKey: expectedPaneKey }
    )
    throw new Error(
      `${err instanceof Error ? err.message : String(err)}\nsendReply=${JSON.stringify(sendReply)}\nmainDiag=${JSON.stringify(diag)}\npageDiag=${JSON.stringify(pageDiag)}`
    )
  }

  // ast-grep-ignore: test-no-real-time-wait -- Bounded settle window to catch any duplicate notification from another window.
  await new Promise((resolve) => setTimeout(resolve, 600))
  const dispatched = await args.app.evaluate(
    (_electron, { fromIndex, paneKey }) =>
      (globalThis.__mwBotGoldenSpy?.notifications ?? [])
        .slice(fromIndex)
        .filter((entry) => entry.paneKey === paneKey),
    { fromIndex: beforeState.count, paneKey: expectedPaneKey }
  )
  expect(
    dispatched,
    `Expected exactly 1 notification for "${expectedPaneKey}" at "${args.stepLabel}", got ${JSON.stringify(dispatched)}`
  ).toHaveLength(1)
  expect(
    dispatched[0]!.senderWindowKey,
    `Notification for "${expectedPaneKey}" at "${args.stepLabel}" came from wrong window`
  ).toBe(args.expectedOwnerWindowKey)
  await assertNoDuplicateNotifications(args.app, args.stepLabel)
  return dispatched[0]!
}
