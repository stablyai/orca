import { randomUUID } from 'node:crypto'
import { expect, type ElectronApplication, type Page } from '@stablyai/playwright-test'
import { structuredAgentSessionMessageSendMutation } from '../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/structured-agent-session-projection'

export type RecordedNotificationDispatch = {
  readonly senderWebContentsId: number
  readonly senderWindowKey: string
  readonly notificationId: string | null
  readonly paneKey: string | null
  readonly worktreeId: string | null
  readonly title: string
  readonly body: string
  readonly source: string | null
  readonly isActiveWorktree: boolean
  readonly delivered: boolean
}

export type RecordedFocusDelivery = {
  readonly windowKey: string
  readonly kind: 'focusEditorTab' | 'focus' | 'showInactive'
  readonly tabId?: string
  readonly worktreeId?: string
}

type GoldenMainSpyState = {
  notifications: RecordedNotificationDispatch[]
  focusEvents: RecordedFocusDelivery[]
  windowKeyByWcId: Map<number, string>
  wrappedWcIds: Set<number>
  windowListenerInstalled: boolean
  notificationSpyInstalled: boolean
}

declare global {
  var __mwBotGoldenSpy: GoldenMainSpyState | undefined
}

/**
 * Install main-process spies for the bot pop-out golden journey (idempotent across launch milestones):
 * - intercepts `notifications:dispatch` to prove no notification ever fires twice across windows
 * - intercepts `ui:focusEditorTab` and BrowserWindow focus/reveal calls to verify CLI `--focus` routing
 */
export async function installBotJourneyMainSpies(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ app: eApp, BrowserWindow, ipcMain }) => {
    const state: GoldenMainSpyState = globalThis.__mwBotGoldenSpy ?? {
      notifications: [],
      focusEvents: [],
      windowKeyByWcId: new Map(),
      wrappedWcIds: new Set(),
      windowListenerInstalled: false,
      notificationSpyInstalled: false
    }
    globalThis.__mwBotGoldenSpy = state

    const resolveKeyForWc = (wc: Electron.WebContents): string =>
      state.windowKeyByWcId.get(wc.id) ?? 'main'

    const wrapWindow = (win: Electron.BrowserWindow): void => {
      if (win.isDestroyed()) {
        return
      }
      const wc = win.webContents
      if (state.wrappedWcIds.has(wc.id)) {
        return
      }
      state.wrappedWcIds.add(wc.id)

      const refreshWindowKey = (): void => {
        if (win.isDestroyed() || wc.isDestroyed()) {
          return
        }
        void wc
          .executeJavaScript('window.api?.ownership?.windowKey ?? "main"')
          .then((key: unknown) => {
            if (typeof key === 'string' && key.length > 0) {
              state.windowKeyByWcId.set(wc.id, key)
            }
          })
          .catch(() => {})
      }
      wc.on('dom-ready', refreshWindowKey)
      refreshWindowKey()

      const origSend = wc.send.bind(wc)
      const isRecord = (value: unknown): value is Record<string, unknown> =>
        Boolean(value && typeof value === 'object')
      const wrappedSend: typeof wc.send = (channel, ...args) => {
        if (channel === 'ui:focusEditorTab') {
          const payload = isRecord(args[0]) ? args[0] : {}
          state.focusEvents.push({
            windowKey: resolveKeyForWc(wc),
            kind: 'focusEditorTab',
            ...(typeof payload.tabId === 'string' ? { tabId: payload.tabId } : {}),
            ...(typeof payload.worktreeId === 'string' ? { worktreeId: payload.worktreeId } : {})
          })
        }
        return origSend(channel, ...args)
      }
      wc.send = wrappedSend

      const origFocus = win.focus.bind(win)
      win.focus = () => {
        state.focusEvents.push({ windowKey: resolveKeyForWc(wc), kind: 'focus' })
        return origFocus()
      }
      const origShowInactive = win.showInactive.bind(win)
      win.showInactive = () => {
        state.focusEvents.push({ windowKey: resolveKeyForWc(wc), kind: 'showInactive' })
        return origShowInactive()
      }
    }

    for (const existing of BrowserWindow.getAllWindows()) {
      wrapWindow(existing)
    }
    if (!state.windowListenerInstalled) {
      state.windowListenerInstalled = true
      eApp.on('browser-window-created', (_event, win) => {
        wrapWindow(win)
      })
    }

    if (!state.notificationSpyInstalled) {
      type InvokeHandler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Electron stores ipcMain.handle callbacks in _invokeHandlers on ipcMain.
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, InvokeHandler> })
        ._invokeHandlers
      const origDispatch = handlers.get('notifications:dispatch')
      if (origDispatch) {
        state.notificationSpyInstalled = true
        ipcMain.removeHandler('notifications:dispatch')
        ipcMain.handle('notifications:dispatch', async (event, rawRequest: unknown) => {
          const result = await origDispatch(event, rawRequest)
          const isRec = (value: unknown): value is Record<string, unknown> =>
            Boolean(value && typeof value === 'object')
          const req = isRec(rawRequest) ? rawRequest : {}
          const senderKey = await event.sender
            .executeJavaScript('window.api?.ownership?.windowKey ?? "main"')
            .catch(() => resolveKeyForWc(event.sender))
          const resolvedSenderKey = typeof senderKey === 'string' ? senderKey : 'main'
          state.windowKeyByWcId.set(event.sender.id, resolvedSenderKey)
          const delivered = isRec(result) && result.delivered === true
          state.notifications.push({
            senderWebContentsId: event.sender.id,
            senderWindowKey: resolvedSenderKey,
            notificationId: typeof req.notificationId === 'string' ? req.notificationId : null,
            paneKey: typeof req.paneKey === 'string' ? req.paneKey : null,
            worktreeId: typeof req.worktreeId === 'string' ? req.worktreeId : null,
            title: typeof req.title === 'string' ? req.title : '',
            body: typeof req.body === 'string' ? req.body : '',
            source: typeof req.source === 'string' ? req.source : null,
            isActiveWorktree: req.isActiveWorktree === true,
            delivered
          })
          return result
        })
      }
    }
  })
}

export async function clearFocusSpyEvents(app: ElectronApplication): Promise<void> {
  await app.evaluate(() => {
    if (globalThis.__mwBotGoldenSpy) {
      globalThis.__mwBotGoldenSpy.focusEvents.length = 0
    }
  })
}

export async function readFocusSpyEvents(
  app: ElectronApplication
): Promise<RecordedFocusDelivery[]> {
  return app.evaluate(() => [...(globalThis.__mwBotGoldenSpy?.focusEvents ?? [])])
}

/** Assert that no notification id or event payload has ever been dispatched twice across windows. */
export async function assertNoDuplicateNotifications(
  app: ElectronApplication,
  stepLabel: string
): Promise<RecordedNotificationDispatch[]> {
  const recorded = await app.evaluate(() => [...(globalThis.__mwBotGoldenSpy?.notifications ?? [])])
  const seenById = new Map<string, RecordedNotificationDispatch>()
  const seenByPayloadWindow = new Map<string, string>()

  for (const entry of recorded) {
    if (entry.notificationId) {
      const prior = seenById.get(entry.notificationId)
      expect(
        prior,
        `Duplicate notification id "${entry.notificationId}" at step "${stepLabel}": first from "${prior?.senderWindowKey}", again from "${entry.senderWindowKey}"`
      ).toBeUndefined()
      seenById.set(entry.notificationId, entry)
    }
    if (entry.paneKey && (entry.title || entry.body)) {
      const dedupeKey = `${entry.paneKey}|${entry.source ?? ''}|${entry.title}|${entry.body}`
      const priorWindow = seenByPayloadWindow.get(dedupeKey)
      if (priorWindow && priorWindow !== entry.senderWindowKey) {
        throw new Error(
          `Duplicate notification across windows at step "${stepLabel}" for "${dedupeKey}": "${priorWindow}" and "${entry.senderWindowKey}"`
        )
      }
      seenByPayloadWindow.set(dedupeKey, entry.senderWindowKey)
    }
  }
  return recorded
}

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
  const expectedPaneKey = chatPaneKey(args.sessionId)
  const beforeCount = await args.app.evaluate(
    () => globalThis.__mwBotGoldenSpy?.notifications.length ?? 0
  )
  const mutation = structuredAgentSessionMessageSendMutation({
    sessionId: args.sessionId,
    clientOperationId: randomUUID(),
    expectedRuntimeFence: null,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: args.promptText }] }
  })
  const sendReply = await args.rpcPage.evaluate(
    (params) => window.api.runtime.call({ method: 'agentSession.send', params }),
    mutation
  )
  expect(
    sendReply && typeof sendReply === 'object' && 'ok' in sendReply && sendReply.ok === true,
    `agentSession.send failed at "${args.stepLabel}": ${JSON.stringify(sendReply)}`
  ).toBe(true)

  await expect
    .poll(
      async () =>
        args.app.evaluate(
          (_electron, { fromIndex, paneKey }) =>
            (globalThis.__mwBotGoldenSpy?.notifications ?? [])
              .slice(fromIndex)
              .filter((entry) => entry.paneKey === paneKey).length,
          { fromIndex: beforeCount, paneKey: expectedPaneKey }
        ),
      {
        timeout: 30_000,
        message: `Expected bot notification for "${expectedPaneKey}" at "${args.stepLabel}"`
      }
    )
    .toBeGreaterThanOrEqual(1)

  // ast-grep-ignore: test-no-real-time-wait -- Bounded settle window to catch any duplicate notification from another window.
  await new Promise((resolve) => setTimeout(resolve, 600))
  const dispatched = await args.app.evaluate(
    (_electron, { fromIndex, paneKey }) =>
      (globalThis.__mwBotGoldenSpy?.notifications ?? [])
        .slice(fromIndex)
        .filter((entry) => entry.paneKey === paneKey),
    { fromIndex: beforeCount, paneKey: expectedPaneKey }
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
