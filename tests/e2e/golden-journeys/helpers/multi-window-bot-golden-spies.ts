import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, type ElectronApplication } from '@stablyai/playwright-test'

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
