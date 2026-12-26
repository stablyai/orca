import { expect, type Page } from '@stablyai/playwright-test'
import { buildFreshShellProbeInputSequence } from '../../e2e/terminal/input/terminal-probe-input-sequence'
import {
  getTerminalContent,
  resolveActiveTabId,
  type ActivePaneHookDescriptor
} from '../../e2e/terminal/layout/terminal-pane-identity'

export async function waitForActivePaneHookDescriptor(
  page: Page,
  timeoutMs = 15_000
): Promise<ActivePaneHookDescriptor> {
  let descriptor: ActivePaneHookDescriptor | null = null
  await expect
    .poll(
      async () => {
        const tabId = await resolveActiveTabId(page)
        if (!tabId) {
          descriptor = null
          return false
        }
        descriptor = await page.evaluate((tabId) => {
          const layoutHasLeaf = (node: unknown, targetLeafId: string): boolean => {
            if (!node || typeof node !== 'object') {
              return false
            }
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restored layout-owner e2e; the value is read from the app under test and the assertion that follows checks its shape.
            const record = node as {
              type?: unknown
              leafId?: unknown
              first?: unknown
              second?: unknown
            }
            if (record.type === 'leaf') {
              return record.leafId === targetLeafId
            }
            return (
              layoutHasLeaf(record.first, targetLeafId) ||
              layoutHasLeaf(record.second, targetLeafId)
            )
          }

          const store = window.__store
          const manager = window.__paneManagers?.get(tabId)
          if (!store || !manager) {
            return null
          }
          const state = store.getState()
          const worktreeId = state.activeWorktreeId
          if (
            !worktreeId ||
            !(state.tabsByWorktree[worktreeId] ?? []).some((tab) => tab.id === tabId)
          ) {
            return null
          }

          const activePane = manager.getActivePane?.() ?? manager.getPanes?.()[0]
          const leafId = activePane?.leafId ?? null
          const layout = state.terminalLayoutsByTabId[tabId]
          if (
            !leafId ||
            !layoutHasLeaf(layout?.root, leafId) ||
            layout?.ptyIdsByLeafId?.[leafId] !== activePane?.container?.dataset?.ptyId
          ) {
            return null
          }
          return { paneKey: `${tabId}:${leafId}`, worktreeId }
        }, tabId)
        return descriptor !== null
      },
      {
        timeout: timeoutMs,
        // Hook IPC drops status until the store layout knows this leaf, even if its DOM already has a PTY.
        message: 'Active terminal pane did not become routable for hook status IPC'
      }
    )
    .toBe(true)

  if (!descriptor) {
    throw new Error('Active terminal pane descriptor disappeared after routing wait')
  }
  return descriptor
}

// PTY ids are absent from the DOM; identify candidates through unique echoed buffer markers.
export async function discoverActivePtyId(page: Page): Promise<string> {
  const marker = `__PTY_PROBE_${Date.now()}__`

  const readCandidateIds = async (): Promise<string[]> => {
    const tabId = await resolveActiveTabId(page)
    if (!tabId) {
      return []
    }
    return page.evaluate((tabId) => {
      const store = window.__store
      if (!store) {
        return []
      }
      return store.getState().ptyIdsByTabId[tabId] ?? []
    }, tabId)
  }

  await expect
    .poll(readCandidateIds, {
      timeout: 15_000,
      message: 'discoverActivePtyId: active tab never received PTY candidates'
    })
    .not.toEqual([])

  const candidateIds = await readCandidateIds()

  if (candidateIds.length === 0) {
    // Refuse blind probes that could write into unrelated shells and hide a broken tab-to-PTY mapping.
    throw new Error('discoverActivePtyId: active tab has no PTY candidates in store')
  }

  const candidateInputs = candidateIds.map((_id, index) =>
    buildFreshShellProbeInputSequence(`echo ${marker}_${index}\r`)
  )

  await page.evaluate(
    ({ candidateIds, candidateInputs }) => {
      // Echo numeric indices because opaque daemon ids may contain shell metacharacters.
      for (const [index, id] of candidateIds.entries()) {
        for (const input of candidateInputs[index] ?? []) {
          window.api.pty.write(String(id), input, 'driving')
        }
      }
    },
    { candidateIds, candidateInputs }
  )

  let foundPtyId: string | null = null
  await expect
    .poll(
      async () => {
        const content = await getTerminalContent(page)
        const markerRe = new RegExp(`${marker}_(\\d+)`, 'g')
        const matches = [...content.matchAll(markerRe)]
        if (matches.length > 0) {
          const index = Number(matches.at(-1)?.[1] ?? Number.NaN)
          foundPtyId = Number.isInteger(index) ? (candidateIds[index] ?? null) : null
          return true
        }
        return false
      },
      { timeout: 10_000, message: 'PTY marker did not appear in terminal buffer' }
    )
    .toBe(true)

  if (!foundPtyId) {
    throw new Error('discoverActivePtyId: no marker found in terminal buffer')
  }

  return foundPtyId
}
