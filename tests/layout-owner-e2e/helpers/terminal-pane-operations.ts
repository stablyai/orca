import { expect, type Page } from '@stablyai/playwright-test'
import {
  getTerminalContent,
  readPaneIdentitySnapshot,
  resolveActiveTabId
} from '../../e2e/terminal/layout/terminal-pane-identity'
import {
  REQUEST_ACTIVE_TERMINAL_PANE_CLOSE_EVENT,
  REQUEST_ACTIVE_TERMINAL_PANE_SPLIT_EVENT
} from '../../../src/renderer/src/constants/terminal'

export async function readTerminalPaneDomLeafOrder(page: Page): Promise<string[]> {
  const snapshot = await readPaneIdentitySnapshot(page)
  if (!snapshot) {
    return []
  }

  return page.evaluate((tabId) => {
    const manager = window.__paneManagers?.get(tabId)
    if (!manager) {
      return []
    }
    const paneElements = new Set(manager.getPanes().map((pane) => pane.container))
    return Array.from(document.querySelectorAll<HTMLElement>('.pane[data-leaf-id]'))
      .filter((element) => paneElements.has(element))
      .map((element) => element.dataset.leafId ?? '')
      .filter((leafId) => leafId.length > 0)
  }, snapshot.tabId)
}

export async function moveTerminalPaneByLeafId(
  page: Page,
  sourceLeafId: string,
  targetLeafId: string,
  zone: 'top' | 'bottom' | 'left' | 'right'
): Promise<void> {
  const snapshot = await readPaneIdentitySnapshot(page)
  if (!snapshot) {
    throw new Error('moveTerminalPaneByLeafId: no active terminal tab')
  }

  await page.evaluate(
    ({ tabId, sourceLeafId, targetLeafId, zone }) => {
      const manager = window.__paneManagers?.get(tabId)
      if (!manager) {
        throw new Error('moveTerminalPaneByLeafId: active pane manager not ready')
      }
      const sourcePaneId = manager.getNumericIdForLeaf(sourceLeafId)
      const targetPaneId = manager.getNumericIdForLeaf(targetLeafId)
      if (sourcePaneId == null || targetPaneId == null) {
        throw new Error('moveTerminalPaneByLeafId: source or target leaf is not mounted')
      }
      manager.movePane(sourcePaneId, targetPaneId, zone)
    },
    { tabId: snapshot.tabId, sourceLeafId, targetLeafId, zone }
  )
}

export async function sendToTerminal(page: Page, ptyId: string, text: string): Promise<void> {
  await page.evaluate(
    ({ ptyId, text }) => {
      window.api.pty.write(ptyId, text, 'driving')
    },
    { ptyId, text }
  )
}

export async function execInTerminal(page: Page, ptyId: string, command: string): Promise<void> {
  await sendToTerminal(page, ptyId, `${command}\r`)
}

export async function waitForActiveTerminalManager(page: Page, timeoutMs = 30_000): Promise<void> {
  await expect
    .poll(
      async () => {
        const tabId = await resolveActiveTabId(page)
        if (!tabId) {
          return false
        }
        return page.evaluate((tabId) => {
          const paneManagers = window.__paneManagers
          if (!paneManagers) {
            return false
          }
          return (paneManagers.get(tabId)?.getPanes?.().length ?? 0) > 0
        }, tabId)
      },
      {
        timeout: timeoutMs,
        message: 'Active terminal PaneManager did not finish mounting'
      }
    )
    .toBe(true)
    .catch(async (error: unknown) => {
      const tabId = await resolveActiveTabId(page).catch(() => null)
      const diagnostic = await page
        .evaluate(async (tabId) => {
          const manager = tabId ? window.__paneManagers?.get(tabId) : undefined
          const report = await window.api.crashReports.getLatestReport()
          return {
            tabId,
            managerPresent: Boolean(manager),
            paneCount: manager?.getPanes?.().length ?? 0,
            reportId: report?.id,
            surface: report?.details.surface,
            rendererError: report?.details.error_message,
            errorStack: report?.details.error_stack,
            componentStack: report?.details.component_stack
          }
        }, tabId)
        .catch(() => null)
      throw new Error(
        `Active terminal PaneManager did not finish mounting: ${JSON.stringify(diagnostic)}`,
        { cause: error }
      )
    })
}

export async function splitActiveTerminalPane(
  page: Page,
  direction: 'vertical' | 'horizontal'
): Promise<void> {
  const tabId = await resolveActiveTabId(page)
  if (!tabId) {
    throw new Error('splitActiveTerminalPane: no active terminal tab')
  }
  await page.evaluate(
    ({ tabId, direction, splitEvent }) => {
      const manager = window.__paneManagers?.get(tabId)
      if (!manager?.getActivePane?.() && !manager?.getPanes?.()[0]) {
        throw new Error('splitActiveTerminalPane: active pane manager not ready')
      }
      // Hidden-window key delivery is unreliable; the pane-menu split event still commits through main.
      window.dispatchEvent(new CustomEvent(splitEvent, { detail: { tabId, direction } }))
    },
    { tabId, direction, splitEvent: REQUEST_ACTIVE_TERMINAL_PANE_SPLIT_EVENT }
  )
}

export async function closeActiveTerminalPane(page: Page): Promise<void> {
  const tabId = await resolveActiveTabId(page)
  if (!tabId) {
    throw new Error('closeActiveTerminalPane: no active terminal tab')
  }
  await requestTerminalPaneClose(page, tabId, 'active')
}

// Use the user close command so main drops the pane before PaneManager cleanup, including unattached panes.
export async function requestTerminalPaneClose(
  page: Page,
  tabId: string,
  pane: 'active' | 'last'
): Promise<void> {
  const leafId = await page.evaluate(
    ({ tabId, pane, closeEvent }) => {
      const manager = window.__paneManagers?.get(tabId)
      if (!manager) {
        throw new Error(`requestTerminalPaneClose: no mounted pane manager for tab ${tabId}`)
      }
      const panes = manager.getPanes()
      const target = pane === 'last' ? panes.at(-1) : (manager.getActivePane() ?? panes[0])
      if (!target || panes.length < 2) {
        return null
      }
      manager.setActivePane(target.id, { focus: false })
      window.dispatchEvent(new CustomEvent(closeEvent, { detail: { tabId } }))
      return target.leafId
    },
    { tabId, pane, closeEvent: REQUEST_ACTIVE_TERMINAL_PANE_CLOSE_EVENT }
  )
  if (!leafId) {
    return
  }
  await expect
    .poll(
      () =>
        page.evaluate(
          ({ tabId, leafId }) =>
            window.__paneManagers
              ?.get(tabId)
              ?.getPanes()
              .some((candidate) => candidate.leafId === leafId) ?? false,
          { tabId, leafId }
        ),
      { timeout: 15_000, message: `pane ${leafId} did not close` }
    )
    .toBe(false)
}

export async function focusLastTerminalPane(page: Page): Promise<void> {
  const tabId = await resolveActiveTabId(page)
  if (!tabId) {
    throw new Error('focusLastTerminalPane: no active terminal tab')
  }
  await page.evaluate((tabId) => {
    const paneManagers = window.__paneManagers
    if (!paneManagers) {
      throw new Error('focusLastTerminalPane: terminal store/manager unavailable')
    }

    const manager = paneManagers.get(tabId)
    const panes = manager?.getPanes?.() ?? []
    const lastPane = panes.at(-1) ?? null
    if (!manager?.setActivePane || !lastPane) {
      throw new Error('focusLastTerminalPane: active pane manager not ready')
    }

    manager.setActivePane(lastPane.id, { focus: true })
  }, tabId)
}

// Hidden-window visibility stays false; count the pane manager’s active layout instead.
export async function countVisibleTerminalPanes(page: Page): Promise<number> {
  const tabId = await resolveActiveTabId(page)
  if (!tabId) {
    return 0
  }
  return page.evaluate((tabId) => {
    const managerCount = window.__paneManagers?.get(tabId)?.getPanes?.().length ?? 0
    if (managerCount > 0) {
      return managerCount
    }

    const layout = window.__store?.getState().terminalLayoutsByTabId[tabId]
    if (!layout) {
      return 0
    }

    // A null root represents the default single pane.
    type N = { type: 'leaf' } | { type: 'split'; first: N | null; second: N | null } | null
    const countLeaves = (node: N): number => {
      if (!node || node.type === 'leaf') {
        return 1
      }
      return countLeaves(node.first) + countLeaves(node.second)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restored layout-owner e2e; the value is read from the app under test and the assertion that follows checks its shape.
    return countLeaves(layout.root as N)
  }, tabId)
}

export async function waitForTerminalOutput(
  page: Page,
  expected: string,
  timeoutMs = 10_000,
  charLimit = 4000
): Promise<void> {
  await expect
    .poll(async () => (await getTerminalContent(page, charLimit)).includes(expected), {
      timeout: timeoutMs,
      message: `Terminal did not contain "${expected}"`
    })
    .toBe(true)
}

export async function waitForPaneCount(
  page: Page,
  expectedCount: number,
  timeoutMs = 10_000
): Promise<void> {
  await expect
    .poll(async () => countVisibleTerminalPanes(page), {
      timeout: timeoutMs,
      message: `Expected ${expectedCount} visible terminal panes`
    })
    .toBe(expectedCount)
}
