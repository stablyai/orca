// IPC delay helper for main-owned window-tab start E2E specs.
import type { ElectronApplication } from '@stablyai/playwright-test'

export async function delayWindowTabTerminalCreate(
  app: ElectronApplication,
  tabIdPrefix: string,
  delayMs: number,
  options?: { writeTabFirst?: boolean }
): Promise<void> {
  await app.evaluate(
    ({ ipcMain }, { prefix, delay, writeTabFirst }) => {
      type Handler = (event: unknown, args: unknown) => unknown
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Electron keeps invoke handlers in this private map; the test wraps them.
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
        ._invokeHandlers
      const call = handlers.get('runtime:call')!
      ipcMain.removeHandler('runtime:call')
      ipcMain.handle('runtime:call', async (event, args: unknown) => {
        const params = args && typeof args === 'object' && 'params' in args ? args.params : null
        if (
          args &&
          typeof args === 'object' &&
          'method' in args &&
          args.method === 'terminal.create' &&
          params &&
          typeof params === 'object' &&
          'windowTab' in params &&
          'tabId' in params &&
          String(params.tabId).startsWith(prefix)
        ) {
          if (writeTabFirst && 'windowTabCreate' in params && params.windowTabCreate) {
            const startParams = Object.fromEntries(
              Object.entries(params).filter(([key]) => key !== 'windowTabCreate')
            )
            await call(event, {
              method: 'layout.apply',
              params: { command: params.windowTabCreate }
            })
            await new Promise((resolve) => setTimeout(resolve, delay))
            return call(event, { ...args, params: startParams })
          }
          await new Promise((resolve) => setTimeout(resolve, delay))
        }
        return call(event, args)
      })
    },
    { prefix: tabIdPrefix, delay: delayMs, writeTabFirst: options?.writeTabFirst === true }
  )
}
