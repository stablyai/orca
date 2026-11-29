// Switch-on lane oracle: a window never starts a terminal in a pane main started for one of its tabs.
import type { ElectronApplication } from '@stablyai/playwright-test'
import { closeElectronAppForE2E } from './electron-process-shutdown'

declare global {
  var __mainStartedPanes: Set<string> | undefined
  var __windowStartedPanes: string[] | undefined
}

/** Records main's accepted window-tab starts and every window terminal start naming one of those panes. */
export async function installMainStartedPaneSpawnOracle(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain }) => {
    if (globalThis.__mainStartedPanes) {
      return
    }
    type Handler = (event: unknown, args: unknown) => unknown
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Electron keeps invoke handlers in this private map; the oracle wraps the registered ones.
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers
    const call = handlers.get('runtime:call')
    const spawn = handlers.get('pty:spawn')
    if (!call || !spawn) {
      return
    }
    const started = new Set<string>()
    const windowStarted: string[] = []
    globalThis.__mainStartedPanes = started
    globalThis.__windowStartedPanes = windowStarted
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
      return reply
    })
    ipcMain.removeHandler('pty:spawn')
    ipcMain.handle('pty:spawn', async (event, args: unknown) => {
      const result: unknown = await spawn(event, args)
      const pane = paneOf(args)
      const reattached =
        result && typeof result === 'object' && 'isReattach' in result && result.isReattach === true
      // Either order counts: a window start before main's answer is the same double start.
      if (pane && !reattached) {
        windowStarted.push(pane)
      }
      return result
    })
  })
}

/** Panes main started for a window tab that the window then started a terminal in, too. */
async function windowStartsInMainStartedPanes(app: ElectronApplication): Promise<string[]> {
  return app.evaluate(() =>
    (globalThis.__windowStartedPanes ?? []).filter((pane) =>
      globalThis.__mainStartedPanes?.has(pane)
    )
  )
}

/** Read before the app closes; the returned check throws after shutdown if the window started one. */
export async function readMainStartedPaneOracle(app: ElectronApplication): Promise<() => void> {
  const exited = app.process().exitCode !== null || app.process().signalCode !== null
  const panes = exited
    ? []
    : await Promise.race([
        windowStartsInMainStartedPanes(app).catch((): string[] => []),
        new Promise<string[]>((resolve) => setTimeout(() => resolve([]), 5_000))
      ])
  return () => {
    if (panes.length > 0) {
      throw new Error(`The window started terminals in panes main started: ${panes.join(', ')}`)
    }
  }
}

/** Closes the app, then fails if its window started a terminal in a pane main started. */
export async function closeHoldingMainStartedPanes(
  app: ElectronApplication,
  options?: Parameters<typeof closeElectronAppForE2E>[1]
): Promise<void> {
  const assertMainStartedPanes = await readMainStartedPaneOracle(app)
  await closeElectronAppForE2E(app, options)
  assertMainStartedPanes()
}
