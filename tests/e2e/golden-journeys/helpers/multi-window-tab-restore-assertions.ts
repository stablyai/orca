import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import { assertNothingShownTwice } from './multi-window-golden-assertions'
import {
  assertRestoredTerminalMarkersAndEcho,
  assertWindowGroupsAndTabs
} from './multi-window-golden-terminal-probes'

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
