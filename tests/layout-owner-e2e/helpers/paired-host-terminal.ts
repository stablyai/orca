// Map a host terminal to its paired client’s mirrored surface without re-deriving ids in every spec.

import type { Page } from '@stablyai/playwright-test'

export type PairedHostTerminal = {
  /** The host's own tab id, for host-side RPCs. */
  hostTabId: string
  /** The host terminal handle, for terminal.* RPCs such as closeTab. */
  terminal: string
  /** The id the paired client mirrors the host tab under. */
  webTabId: string
}

export async function callEnvironment(
  page: Page,
  environmentId: string,
  method: string,
  params: unknown
): Promise<unknown> {
  return page.evaluate(
    async ({ environmentId, method, params }) => {
      const response = await window.api.runtimeEnvironments.call({
        selector: environmentId,
        method,
        params
      })
      if (!response.ok) {
        throw new Error(`${response.error.code}: ${response.error.message}`)
      }
      return response.result
    },
    { environmentId, method, params }
  )
}

// Read this tab’s buffer; active-tab lookup can hide failures in a different revealed tab.
export async function readPairedPaneContent(page: Page, webTabId: string): Promise<string> {
  return page.evaluate((id) => {
    const manager = window.__paneManagers?.get(id)
    const pane = manager?.getActivePane?.() ?? manager?.getPanes?.()[0] ?? null
    return pane?.serializeAddon?.serialize?.() ?? ''
  }, webTabId)
}
