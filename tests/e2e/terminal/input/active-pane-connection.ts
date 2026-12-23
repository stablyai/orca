import type { Page } from '@stablyai/playwright-test'
import type { PtyTransport } from '../../../../src/renderer/src/components/terminal-pane/pty-transport/pty-transport-types'
import { parseRemoteRuntimePtyId } from '../../../../src/shared/remote-runtime/remote-runtime-pty-id'
import { resolveActiveTabId } from '../layout/terminal-pane-identity'

export type ActivePaneConnection = {
  leafId: string
  /** The terminal the live connection is bound to; the pane's DOM id can name it earlier. */
  handle: string | null
  connected: boolean
  holdingInput: boolean
  undeliveredInput: boolean
  /** Input every pane read so far has emitted since its first read, so a remount keeps what was typed. */
  paneInput: string
  focused: boolean
}

type PaneInputLog = Window & { __e2ePaneInput?: { text: string; recorded: WeakSet<object> } }
type Hook = { memoizedState: { current?: unknown } | null; next?: Hook | null }
type Fiber = { return: Fiber | null; memoizedState: Hook | null }

/** Reads the active pane's own connection object, which only React refs hold. */
export async function readActivePaneConnection(page: Page): Promise<ActivePaneConnection | null> {
  const tabId = await resolveActiveTabId(page)
  const pane = await page.evaluate((id) => {
    const manager = window.__paneManagers?.get(id ?? '')
    const active = manager?.getActivePane?.() ?? manager?.getPanes?.()[0]
    if (!active) {
      return null
    }
    const findTransport = (): PtyTransport | null => {
      let fiber: Fiber | null = null
      for (let el: Element | null = active.container; el && !fiber; el = el.parentElement) {
        const key = Object.keys(el).find((name) => name.startsWith('__reactFiber$'))
        fiber = key ? Reflect.get(el, key) : null
      }
      for (; fiber; fiber = fiber.return) {
        for (let hook = fiber.memoizedState; hook; hook = hook.next ?? null) {
          const transports = hook.memoizedState?.current
          const transport: PtyTransport | undefined =
            transports instanceof Map ? transports.get(active.id) : undefined
          if (typeof transport?.isConnected === 'function') {
            return transport
          }
        }
      }
      return null
    }
    const target: PaneInputLog = window
    const input = (target.__e2ePaneInput ??= { text: '', recorded: new WeakSet() })
    if (!input.recorded.has(active.terminal)) {
      input.recorded.add(active.terminal)
      active.terminal.onData((data) => {
        input.text += data
      })
    }
    const transport = findTransport()
    const textarea = active.container.querySelector('.xterm-helper-textarea')
    return {
      leafId: active.leafId,
      ptyId: transport?.getPtyId() ?? '',
      connected: transport?.isConnected() ?? false,
      holdingInput: transport?.isHoldingInput?.() ?? false,
      undeliveredInput: transport?.hasUndeliveredInput?.() ?? false,
      paneInput: input.text,
      focused: textarea !== null && document.activeElement === textarea
    }
  }, tabId)
  if (!pane) {
    return null
  }
  const { ptyId, ...connection } = pane
  return { ...connection, handle: parseRemoteRuntimePtyId(ptyId)?.handle ?? null }
}
