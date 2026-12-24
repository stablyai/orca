// Switch-on lane oracle: a window never starts a terminal in a pane main started or restored.
import type { ElectronApplication } from '@stablyai/playwright-test'
import { closeElectronAppForE2E } from './electron-process-shutdown'

type WindowStartedPaneRecord = {
  pane: string
  category: 'main-started' | 'restored-at-launch' | 'after-live-pane' | 'initial-tab'
  hadSessionId: boolean
  replacesPtyId: boolean
  attachOnlyView: boolean
  resumeOrigin: string | null
}

declare global {
  var __mainStartedPanes: Set<string> | undefined
  var __restoredPanesAtLaunch: Set<string> | undefined
  var __seenLivePanes: Set<string> | undefined
  var __initialTabPanes: Set<string> | undefined
  var __windowStartedPanes: string[] | undefined
  var __windowStartedRestoredPanes: WindowStartedPaneRecord[] | undefined
}

/** Records main's accepted starts, persisted restored panes, and every window terminal start naming one. */
export async function installMainStartedPaneSpawnOracle(app: ElectronApplication): Promise<void> {
  await app.evaluate(async ({ ipcMain }) => {
    if (globalThis.__mainStartedPanes) {
      return
    }
    type Handler = (event: unknown, args?: unknown) => unknown
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Electron keeps invoke handlers in this private map; the oracle wraps the registered ones.
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers
    const call = handlers.get('runtime:call')
    const spawn = handlers.get('pty:spawn')
    if (!call || !spawn) {
      return
    }
    const started = new Set<string>()
    const restoredAtLaunch = new Set<string>()
    const seenLive = new Set<string>()
    const initialTabs = new Set<string>()
    const windowStarted: string[] = []
    const windowStartedRestored: WindowStartedPaneRecord[] = []
    globalThis.__mainStartedPanes = started
    globalThis.__restoredPanesAtLaunch = restoredAtLaunch
    globalThis.__seenLivePanes = seenLive
    globalThis.__initialTabPanes = initialTabs
    globalThis.__windowStartedPanes = windowStarted
    globalThis.__windowStartedRestoredPanes = windowStartedRestored

    // Snapshot every pane already persisted in main's local session before this window connects.
    const collectLeaves = (node: unknown, out: string[]): void => {
      if (!node || typeof node !== 'object') {
        return
      }
      if (
        'type' in node &&
        node.type === 'leaf' &&
        'leafId' in node &&
        typeof node.leafId === 'string'
      ) {
        out.push(node.leafId)
        return
      }
      if ('first' in node) {
        collectLeaves(node.first, out)
      }
      if ('second' in node) {
        collectLeaves(node.second, out)
      }
    }
    const sessionGet = handlers.get('session:get')
    if (sessionGet) {
      try {
        const persisted = await Promise.resolve(sessionGet(null))
        if (
          persisted &&
          typeof persisted === 'object' &&
          'terminalLayoutsByTabId' in persisted &&
          persisted.terminalLayoutsByTabId &&
          typeof persisted.terminalLayoutsByTabId === 'object'
        ) {
          for (const [tabId, layout] of Object.entries(
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: checked to be a non-null object just above; values are narrowed per entry.
            persisted.terminalLayoutsByTabId as Record<string, unknown>
          )) {
            if (layout && typeof layout === 'object' && 'root' in layout) {
              const leafIds: string[] = []
              collectLeaves(layout.root, leafIds)
              for (const leafId of leafIds) {
                restoredAtLaunch.add(`${tabId}:${leafId}`)
              }
            }
          }
        }
      } catch {
        // Best-effort snapshot; tests without a persisted session have no restored panes.
      }
    }

    const paneOf = (value: unknown): string | null =>
      value &&
      typeof value === 'object' &&
      'tabId' in value &&
      'leafId' in value &&
      typeof value.tabId === 'string' &&
      typeof value.leafId === 'string'
        ? `${value.tabId}:${value.leafId}`
        : null
    ipcMain.removeHandler('runtime:call')
    ipcMain.handle('runtime:call', async (event, args: unknown) => {
      const reply: unknown = await call(event, args)
      const params = args && typeof args === 'object' && 'params' in args ? args.params : null
      const pane = paneOf(params)
      if (
        pane &&
        args &&
        typeof args === 'object' &&
        'method' in args &&
        args.method === 'terminal.create' &&
        params &&
        typeof params === 'object' &&
        'windowTab' in params &&
        reply &&
        typeof reply === 'object' &&
        'ok' in reply &&
        reply.ok === true &&
        // A refused create (tab_exists, tab_not_found) started nothing; a reattach joined another's start.
        !(
          'result' in reply &&
          reply.result &&
          typeof reply.result === 'object' &&
          ('refused' in reply.result ||
            ('terminal' in reply.result &&
              reply.result.terminal &&
              typeof reply.result.terminal === 'object' &&
              'isReattach' in reply.result.terminal &&
              reply.result.terminal.isReattach === true))
        )
      ) {
        started.add(pane)
      }
      if (
        args &&
        typeof args === 'object' &&
        'method' in args &&
        args.method === 'layout.apply' &&
        params &&
        typeof params === 'object' &&
        'command' in params &&
        params.command &&
        typeof params.command === 'object' &&
        'type' in params.command &&
        params.command.type === 'createTerminalTab' &&
        'initial' in params.command &&
        reply &&
        typeof reply === 'object' &&
        'ok' in reply &&
        reply.ok === true &&
        'result' in reply &&
        reply.result &&
        typeof reply.result === 'object' &&
        'ok' in reply.result &&
        reply.result.ok === true
      ) {
        const initialPane = paneOf(params.command)
        if (initialPane) {
          initialTabs.add(initialPane)
        }
      }
      return reply
    })
    ipcMain.removeHandler('pty:spawn')
    ipcMain.handle('pty:spawn', async (event, args: unknown) => {
      const pane = paneOf(args)
      const isSshOrWsl =
        args &&
        typeof args === 'object' &&
        (('connectionId' in args && Boolean(args.connectionId)) ||
          ('projectRuntime' in args &&
            args.projectRuntime &&
            typeof args.projectRuntime === 'object' &&
            'kind' in args.projectRuntime &&
            args.projectRuntime.kind === 'wsl'))
      const wasRestored = pane !== null && restoredAtLaunch.has(pane)
      const wasSeenLive = pane !== null && seenLive.has(pane)
      const wasInitialTab = pane !== null && initialTabs.has(pane)
      const result: unknown = await spawn(event, args)
      const reattached =
        result && typeof result === 'object' && 'isReattach' in result && result.isReattach === true
      const hasId =
        result && typeof result === 'object' && 'id' in result && typeof result.id === 'string'
      const attachOnlyView = Boolean(
        args && typeof args === 'object' && 'attachOnlyView' in args && args.attachOnlyView === true
      )
      if (pane && hasId && reattached) {
        seenLive.add(pane)
        if (wasRestored && !attachOnlyView && !isSshOrWsl) {
          console.log(
            `[restored-pane-guard] non-attachOnly pty:spawn adopted live terminal on restored pane=${pane}`
          )
        }
      }
      // Either order counts: a window start before main's answer is the same double start.
      if (pane && hasId && !reattached) {
        windowStarted.push(pane)
        if (!isSshOrWsl) {
          const category = started.has(pane)
            ? 'main-started'
            : wasRestored
              ? 'restored-at-launch'
              : wasSeenLive
                ? 'after-live-pane'
                : wasInitialTab
                  ? 'initial-tab'
                  : null
          if (category) {
            windowStartedRestored.push({
              pane,
              category,
              hadSessionId: Boolean(
                args && typeof args === 'object' && 'sessionId' in args && args.sessionId
              ),
              replacesPtyId: Boolean(
                args && typeof args === 'object' && 'replacesPtyId' in args && args.replacesPtyId
              ),
              attachOnlyView,
              resumeOrigin:
                args &&
                typeof args === 'object' &&
                'resumeOrigin' in args &&
                typeof args.resumeOrigin === 'string'
                  ? args.resumeOrigin
                  : null
            })
          }
        }
      }
      return result
    })
  })
}

/** Panes main started or restored that the window then started a terminal in itself. */
async function windowStartsInGuardedPanes(
  app: ElectronApplication
): Promise<{ mainStarted: string[]; restored: WindowStartedPaneRecord[] }> {
  return app.evaluate(() => ({
    mainStarted: (globalThis.__windowStartedPanes ?? []).filter((pane) =>
      globalThis.__mainStartedPanes?.has(pane)
    ),
    restored: globalThis.__windowStartedRestoredPanes ?? []
  }))
}

/** Read before the app closes; the returned check throws after shutdown if the window started one. */
export async function readMainStartedPaneOracle(app: ElectronApplication): Promise<() => void> {
  let exited = true
  try {
    const proc = app.process()
    exited = !proc || proc.exitCode !== null || proc.signalCode !== null
  } catch {
    exited = true
  }
  const found = exited
    ? { mainStarted: [], restored: [] }
    : await Promise.race([
        windowStartsInGuardedPanes(app).catch(() => ({ mainStarted: [], restored: [] })),
        new Promise<{ mainStarted: string[]; restored: WindowStartedPaneRecord[] }>((resolve) =>
          setTimeout(() => resolve({ mainStarted: [], restored: [] }), 5_000)
        )
      ])
  return () => {
    const violations = [
      ...found.mainStarted
        .filter((pane) => !found.restored.some((entry) => entry.pane === pane))
        .map((pane) => `${pane} (main-started)`),
      ...found.restored.map(
        (entry) =>
          `${entry.pane} (${entry.category}, sessionId=${entry.hadSessionId}, replacesPtyId=${entry.replacesPtyId}, attachOnlyView=${entry.attachOnlyView}, resumeOrigin=${entry.resumeOrigin ?? 'none'})`
      )
    ]
    if (violations.length > 0) {
      throw new Error(
        `The window started terminals in panes main owns/restored: ${violations.join('; ')}`
      )
    }
  }
}

/** Closes the app, then fails if its window started a terminal in a pane main started or restored. */
export async function closeHoldingMainStartedPanes(
  app: ElectronApplication,
  options?: Parameters<typeof closeElectronAppForE2E>[1]
): Promise<void> {
  const assertMainStartedPanes = await readMainStartedPaneOracle(app)
  await closeElectronAppForE2E(app, options)
  assertMainStartedPanes()
}
