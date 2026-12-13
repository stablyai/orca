import { expect, type ElectronApplication, type Page } from '@stablyai/playwright-test'
import { waitForPtyShellEcho } from '../../terminal/lifecycle/terminal-pty-readiness'
import { assertNothingShownTwice } from './multi-window-golden-assertions'
import {
  assertRestoredTerminalMarkersAndEcho,
  assertWindowGroupsAndTabs
} from './multi-window-golden-terminal-probes'
import { activateTerminalTabInWorkspace } from './multi-window-pane-move-probes'

type TabRef = { readonly unifiedTabId: string; readonly terminalTabId: string }

/** Verify exact restored group/tab placement, scrollback integrity, and live echo after relaunch. */
export async function assertRestoredTabWindowJourneyState(args: {
  app: ElectronApplication
  restoredMainPage: Page
  restoredTabWin1Page: Page
  restoredTabWin2Page: Page
  wt1: string
  wt2: string
  expectedMainWt1Order: readonly string[]
  tabA: TabRef
  tabB: TabRef
  tabC: TabRef
  restoreSplitTab: TabRef
  wt2Tab: TabRef
}): Promise<void> {
  await assertWindowGroupsAndTabs({
    page: args.restoredMainPage,
    worktreeId: args.wt1,
    expectedGroups: [args.expectedMainWt1Order],
    excludedTabIds: [args.tabB.unifiedTabId, args.restoreSplitTab.unifiedTabId],
    label: 'restored main wt1 strip'
  })
  await assertWindowGroupsAndTabs({
    page: args.restoredTabWin1Page,
    worktreeId: args.wt1,
    expectedGroups: [[args.tabB.unifiedTabId], [args.restoreSplitTab.unifiedTabId]],
    excludedTabIds: [args.tabA.unifiedTabId, args.tabC.unifiedTabId],
    label: 'restored split tab window 1'
  })
  await assertWindowGroupsAndTabs({
    page: args.restoredTabWin2Page,
    worktreeId: args.wt2,
    expectedGroups: [[args.wt2Tab.unifiedTabId]],
    label: 'restored tab window 2'
  })

  await assertRestoredTerminalMarkersAndEcho({
    page: args.restoredTabWin1Page,
    worktreeId: args.wt1,
    expectedTabId: args.tabB.terminalTabId,
    expectedMarkers: ['mw-t3-b0-ok', 'mw-t3-b1-ok', 'mw-t3-b2-ok', 'mw-t3-b3-ok'],
    echoAfterRestore: { prefix: 'mw-t3-b4', suffix: '-ok' },
    label: 'restored tabB'
  })
  await assertRestoredTerminalMarkersAndEcho({
    page: args.restoredTabWin1Page,
    worktreeId: args.wt1,
    expectedTabId: args.restoreSplitTab.terminalTabId,
    expectedMarkers: ['mw-t3-rs-ok'],
    label: 'restored split tab'
  })
  await assertRestoredTerminalMarkersAndEcho({
    page: args.restoredTabWin2Page,
    worktreeId: args.wt2,
    expectedTabId: args.wt2Tab.terminalTabId,
    expectedMarkers: ['mw-t3-wt2-ok'],
    label: 'restored wt2 tab'
  })
  await assertRestoredTerminalMarkersAndEcho({
    page: args.restoredMainPage,
    worktreeId: args.wt1,
    expectedTabId: args.tabA.terminalTabId,
    expectedMarkers: ['mw-t3-a0-ok', 'mw-t3-a1-ok', 'mw-t3-a2-ok'],
    label: 'restored main tabA'
  })
  await assertRestoredTerminalMarkersAndEcho({
    page: args.restoredMainPage,
    worktreeId: args.wt1,
    expectedTabId: args.tabC.terminalTabId,
    expectedMarkers: ['mw-t3-c0-ok'],
    label: 'restored main tabC'
  })
  await assertNothingShownTwice(args.app, 3, 'after verifying all restored tab windows')
}

export async function splitTerminalInTabWindow(
  tabPage: Page,
  worktreeId: string,
  existingUnifiedTabId: string
): Promise<{ unifiedTabId: string; terminalTabId: string; ptyId: string }> {
  const besideGroupId = await tabPage.evaluate(
    (id) => window.__store?.getState().groupsByWorktree[id]?.[0]?.id ?? null,
    worktreeId
  )
  expect(besideGroupId).toBeTruthy()
  const reply = await tabPage.evaluate(
    async ({ ws, groupId }) => {
      const response = await window.api.runtime.call({
        method: 'layout.apply',
        params: {
          command: {
            type: 'createTerminalTab',
            workspace: ws,
            tabId: crypto.randomUUID(),
            leafId: crypto.randomUUID(),
            groupId: crypto.randomUUID(),
            split: { besideGroupId: groupId, direction: 'right' }
          }
        }
      })
      const result =
        response && typeof response === 'object' && 'result' in response ? response.result : null
      return result && typeof result === 'object' ? result : null
    },
    { ws: worktreeId, groupId: besideGroupId! }
  )
  expect(reply && 'ok' in reply && reply.ok === true).toBe(true)

  let created: { unifiedTabId: string; terminalTabId: string } | null = null
  await expect
    .poll(
      async () => {
        created = await tabPage.evaluate(
          ({ ws, existingId }) => {
            const state = window.__store?.getState()
            if ((state?.groupsByWorktree[ws] ?? []).length !== 2) {
              return null
            }
            const tab = (state?.unifiedTabsByWorktree[ws] ?? []).find(
              (entry) => entry.contentType === 'terminal' && entry.id !== existingId
            )
            return tab ? { unifiedTabId: tab.id, terminalTabId: tab.entityId } : null
          },
          { ws: worktreeId, existingId: existingUnifiedTabId }
        )
        return created
      },
      { timeout: 20_000, message: 'Split group inside tab window did not materialize' }
    )
    .not.toBeNull()

  await activateTerminalTabInWorkspace(tabPage, worktreeId, created!.terminalTabId)
  let ptyId: string | null = null
  await expect
    .poll(
      async () => {
        ptyId = await tabPage.evaluate((termTabId) => {
          const manager = window.__paneManagers?.get(termTabId)
          const pane = manager?.getActivePane?.() ?? manager?.getPanes?.()[0] ?? null
          return pane?.container?.dataset?.ptyId ?? null
        }, created!.terminalTabId)
        return ptyId
      },
      { timeout: 30_000, message: 'Split tab terminal pane did not receive a PTY binding' }
    )
    .not.toBeNull()
  await activateTerminalTabInWorkspace(tabPage, worktreeId, created!.terminalTabId)
  await waitForPtyShellEcho(tabPage, ptyId!, 20_000)
  return { ...created!, ptyId: ptyId! }
}

export async function closeSplitTabAndWaitRetired(args: {
  tabPage: Page
  worktreeId: string
  workspaceIdentity: string
  windowKey: string
  unifiedTabId: string
  ptyId: string
}): Promise<void> {
  await args.tabPage.evaluate((tabId) => {
    window.__store!.getState().closeUnifiedTab(tabId)
  }, args.unifiedTabId)
  await expect
    .poll(
      () =>
        args.tabPage.evaluate(
          async ({ ws, identity, winKey, closedPtyId }) => {
            const groups = window.__store?.getState().groupsByWorktree[ws] ?? []
            if (groups.length !== 1) {
              return false
            }
            const snapshot = await window.api.ownership?.get?.()
            const splitEntry = snapshot?.splitByWorkspace?.[identity]?.find(
              (entry) => entry.windowKey === winKey
            )
            if (!splitEntry || splitEntry.tabIds.length !== 1) {
              return false
            }
            const { sessions, rexInventoryUnavailable } = await window.api.pty.listSessions()
            return (
              !rexInventoryUnavailable &&
              !sessions.some((session) => session.id === closedPtyId && !session.exiting)
            )
          },
          {
            ws: args.worktreeId,
            identity: args.workspaceIdentity,
            winKey: args.windowKey,
            closedPtyId: args.ptyId
          }
        ),
      { timeout: 15_000, message: 'Closing split tab did not leave 1 group and retire its PTY' }
    )
    .toBe(true)
}
