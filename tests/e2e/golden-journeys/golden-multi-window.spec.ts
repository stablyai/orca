import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, type ElectronApplication } from '@stablyai/playwright-test'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../src/shared/window-ownership/window-claims'
import { test } from '../desktop/electron-fixtures/orca-app'
import { createRestartSession } from '../desktop/electron-fixtures/orca-restart'
import { waitForActiveWorktree, waitForSessionReady } from '../desktop/renderer-probes/store'
import { waitForActivePanePtyId } from '../terminal/input/terminal'
import { splitMarkerEchoCommand } from '../terminal/input/terminal-marker-echo-command'
import {
  execInTerminal,
  waitForActiveTerminalManager,
  waitForTerminalOutput
} from '../terminal/layout/terminal-pane-operations'
import { getTerminalContentForPtyId } from '../terminal/lifecycle/terminal-pty-readiness'
import { createSeededTestRepo } from '../workspaces/repository-fixtures/seeded-test-repo'
import { cleanupTestRepository } from '../global-teardown'
import { dismissSetupScriptPrompts } from '../workspaces/sidebar/sidebar-setup-prompt'
import {
  assertNothingShownTwice,
  findPageByWindowKey,
  quitAppPreservingWindowList
} from './multi-window/multi-window-golden-assertions'
import {
  assertTabLiveAndEcho,
  assertTerminalMarkersExactlyOnce,
  attachGitRepo,
  claimNewWindow,
  closeMainAndLastPopoutThenVerifyRestore,
  closeWindowByKey,
  createTerminalTabAndEcho,
  waitForTabWindowPage
} from './multi-window/multi-window-golden-steps'
import {
  assertInFlightSequenceIntact,
  assertReadmeDraftInStoreAndEditor,
  assertRestoredTerminal,
  ensureTerminalAndTypeMarker,
  startInFlightTerminalSequence
} from './multi-window/multi-window-golden-terminal-probes'
import {
  assertRestoredTabWindowJourneyState,
  closeSplitTabAndWaitRetired,
  splitTerminalInTabWindow
} from './multi-window/multi-window-tab-restore-assertions'
import { runMultiWindowBotPopoutJourney } from './multi-window/multi-window-bot-golden-journey'
import {
  activateBrowserTabInWorkspace,
  activateSimulatorTabInWorkspace,
  activateTerminalTabInWorkspace,
  evalInBrowserGuest,
  readShellPidInTerminal,
  startMoveFixtureServer,
  waitForBrowserGuestReady,
  waitForStoreBrowserUrl,
  waitForWebContentsDestroyed
} from './multi-window/multi-window-pane-move-probes'

test('@golden multi-window journey: pop out project and workspace, type, create worktree, close preserving drafts, quit and restore', async (// oxlint-disable-next-line no-empty-pattern -- manages its own restart session and repos
{}, testInfo) => {
  // Multi-window golden spans Electron launches (pop-out, terminal echo, worktree create, draft transfer, quit+restore, and non-macOS last-window quit+restore).
  test.setTimeout(300_000)

  const repoAPath = createSeededTestRepo({ publishPath: false })
  const repoBPath = createSeededTestRepo({ publishPath: false })
  const session = createRestartSession(testInfo)
  let currentApp: ElectronApplication | undefined

  try {
    // Launch 1
    const firstLaunch = await session.launch()
    currentApp = firstLaunch.app
    const mainPage = firstLaunch.page
    await waitForSessionReady(mainPage)
    await dismissSetupScriptPrompts(mainPage)

    const repoA = await attachGitRepo(mainPage, repoAPath, 2)
    const repoB = await attachGitRepo(mainPage, repoBPath, 2)
    const wtA1 = repoA.primaryWorktreeId
    const wtB1 = repoB.primaryWorktreeId
    const wtB2 = repoB.worktreeIds.find((id) => id !== wtB1)!
    expect(wtB2).toBeTruthy()

    await assertNothingShownTwice(currentApp, 1, 'initial single window')

    // 1. Pop out project A and workspace wtB1 (leaving wtB2 in main).
    const projectWindowKey = await claimNewWindow(mainPage, {
      kind: 'project',
      hostId: 'local',
      repoId: repoA.repoId
    })
    const projectPage = await findPageByWindowKey(currentApp, projectWindowKey)
    await projectPage.waitForLoadState('domcontentloaded')
    await waitForSessionReady(projectPage)
    await expect(
      projectPage.locator(
        `[data-scoped-window-sidebar][data-project-window-repo-id="${repoA.repoId}"]`
      )
    ).toBeVisible({ timeout: 20_000 })

    const workspaceWindowKey = await claimNewWindow(mainPage, {
      kind: 'workspace',
      hostId: 'local',
      workspaceKey: wtB1
    })
    const workspacePage = await findPageByWindowKey(currentApp, workspaceWindowKey)
    await workspacePage.waitForLoadState('domcontentloaded')
    await waitForSessionReady(workspacePage)
    await expect(workspacePage.getByTestId('titlebar-move-back')).toBeVisible({
      timeout: 20_000
    })
    await expect(workspacePage.locator('[data-scoped-window-sidebar]')).toBeVisible({
      timeout: 20_000
    })

    await assertNothingShownTwice(currentApp, 3, 'after popping out project and workspace')

    // 2. Type in a terminal in each window (project, workspace, and main).
    const projectTerminal = await ensureTerminalAndTypeMarker(
      projectPage,
      wtA1,
      'mw-project',
      '-ok'
    )
    const workspaceTerminal = await ensureTerminalAndTypeMarker(
      workspacePage,
      wtB1,
      'mw-workspace',
      '-ok'
    )
    const mainTerminal = await ensureTerminalAndTypeMarker(mainPage, wtB2, 'mw-main', '-ok')
    expect(new Set([projectTerminal.ptyId, workspaceTerminal.ptyId, mainTerminal.ptyId]).size).toBe(
      3
    )

    await assertNothingShownTwice(currentApp, 3, 'after typing in terminals across all 3 windows')

    // 3. Create a worktree in the project window and check it joins that window.
    const createdName = 'mw-proj-child'
    const projectSidebar = projectPage.locator(
      `[data-scoped-window-sidebar][data-project-window-repo-id="${repoA.repoId}"]`
    )
    const repoHeader = projectSidebar.locator(`[data-repo-header-id="${repoA.repoId}"]`).first()
    await repoHeader.hover()
    const createBtn = repoHeader.getByRole('button', {
      name: /Create (?:new worktree|workspace) for|New workspace in/i
    })
    await createBtn.first().click()
    const createDialog = projectPage.getByRole('dialog', { name: /Create (Workspace|Worktree)/i })
    await expect(createDialog).toBeVisible({ timeout: 15_000 })
    await createDialog.getByPlaceholder(/Type a name/i).fill(createdName)
    await createDialog.getByRole('button', { name: /Create (Workspace|Worktree)/i }).click()
    await expect(createDialog).toBeHidden({ timeout: 20_000 })

    await expect(
      projectPage.locator('[role="option"][aria-current="page"]').filter({ hasText: createdName })
    ).toBeVisible({ timeout: 30_000 })
    const createdWorktreeId = await waitForActiveWorktree(projectPage)
    expect(createdWorktreeId).not.toBe(wtA1)

    const ownershipAfterCreate = await assertNothingShownTwice(
      currentApp,
      3,
      'after creating worktree in project window'
    )
    expect(
      ownershipAfterCreate.ownerByWorkspace[
        workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, createdWorktreeId)
      ]
    ).toBe(projectWindowKey)

    // 4. Create an unsaved editor draft in the workspace pop-out, close the pop-out,
    //    and verify the draft survives and the workspace returns to main.
    const draftSentinel = 'UNSAVED-MW-DRAFT-SENTINEL'
    const readmeOnDiskPath = path.join(repoBPath, 'README.md')
    await workspacePage.evaluate(() => {
      const store = window.__store!.getState()
      store.setRightSidebarTab('source-control')
      store.setRightSidebarOpen(true)
    })
    await workspacePage.getByRole('button', { name: 'Explorer' }).click()
    const explorer = workspacePage.locator('[data-orca-explorer-shell]')
    const readmeRow = explorer.locator('[data-file-explorer-row]').filter({
      has: workspacePage.getByText('README.md', { exact: true })
    })
    await expect(readmeRow).toBeVisible({ timeout: 15_000 })
    await readmeRow.click()

    const editor = workspacePage.locator('.rich-markdown-editor')
    await expect(editor).toBeVisible({ timeout: 25_000 })
    await editor.click()
    await workspacePage.keyboard.press('ControlOrMeta+End')
    await workspacePage.keyboard.press('Enter')
    await workspacePage.keyboard.type(draftSentinel)

    await expect
      .poll(
        () =>
          workspacePage.evaluate((sentinel) => {
            const drafts = window.__store?.getState().editorDrafts ?? {}
            return Object.values(drafts).some((text) => text.includes(sentinel))
          }, draftSentinel),
        { timeout: 15_000, message: 'Unsaved draft never populated workspace pop-out editorDrafts' }
      )
      .toBe(true)
    // Confirm the edit is genuinely unsaved on disk before closing the pop-out.
    expect(readFileSync(readmeOnDiskPath, 'utf8')).not.toContain(draftSentinel)

    // Close the workspace pop-out via BrowserWindow.close() so the close-release quiesce flushes drafts.
    await closeWindowByKey(currentApp, workspaceWindowKey)

    const ownershipAfterClose = await assertNothingShownTwice(
      currentApp,
      2,
      'after closing workspace pop-out'
    )
    expect(
      ownershipAfterClose.ownerByWorkspace[workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, wtB1)] ??
        'main'
    ).toBe('main')

    // Switch to the returned workspace in main and confirm README.md's unsaved draft survived in store and editor.
    await assertReadmeDraftInStoreAndEditor(
      mainPage,
      wtB1,
      readmeOnDiskPath,
      draftSentinel,
      'after closing workspace pop-out into main'
    )
    expect(readFileSync(readmeOnDiskPath, 'utf8')).not.toContain(draftSentinel)

    // 5. Quit cleanly (freezing window-list.json), relaunch, and verify restore.
    await quitAppPreservingWindowList(currentApp)
    await session.close(currentApp)
    currentApp = undefined

    const secondLaunch = await session.launch()
    currentApp = secondLaunch.app
    const restoredMainPage = secondLaunch.page
    await waitForSessionReady(restoredMainPage)

    const restoredProjectPage = await findPageByWindowKey(currentApp, projectWindowKey, 45_000)
    await restoredProjectPage.waitForLoadState('domcontentloaded')
    await waitForSessionReady(restoredProjectPage)
    await expect(
      restoredProjectPage.locator(
        `[data-scoped-window-sidebar][data-project-window-repo-id="${repoA.repoId}"]`
      )
    ).toBeVisible({ timeout: 20_000 })

    const ownershipAfterRestore = await assertNothingShownTwice(
      currentApp,
      2,
      'after quit, relaunch, and restore'
    )
    expect(
      ownershipAfterRestore.ownerByWorkspace[workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, wtA1)]
    ).toBe(projectWindowKey)
    expect(
      ownershipAfterRestore.ownerByWorkspace[
        workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, createdWorktreeId)
      ]
    ).toBe(projectWindowKey)
    expect(
      ownershipAfterRestore.ownerByWorkspace[workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, wtB1)] ??
        'main'
    ).toBe('main')
    expect(
      ownershipAfterRestore.ownerByWorkspace[workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, wtB2)] ??
        'main'
    ).toBe('main')

    // Verify restored content in both windows: tabs, panes, live terminal scrollback, and unsaved draft.
    await assertRestoredTerminal(restoredProjectPage, wtA1, projectTerminal.tabId, 'mw-project-ok')
    await assertRestoredTerminal(restoredMainPage, wtB2, mainTerminal.tabId, 'mw-main-ok')
    await assertRestoredTerminal(restoredMainPage, wtB1, workspaceTerminal.tabId, 'mw-workspace-ok')
    await assertReadmeDraftInStoreAndEditor(
      restoredMainPage,
      wtB1,
      readmeOnDiskPath,
      draftSentinel,
      'after quit, relaunch, and restore'
    )
    expect(readFileSync(readmeOnDiskPath, 'utf8')).not.toContain(draftSentinel)

    await assertNothingShownTwice(
      currentApp,
      2,
      'after verifying restored tabs, panes, scrollback, and drafts'
    )

    if (process.platform !== 'darwin') {
      const prevApp = currentApp
      currentApp = undefined
      currentApp = await closeMainAndLastPopoutThenVerifyRestore({
        app: prevApp,
        mainPage: restoredMainPage,
        popoutWindowKey: projectWindowKey,
        repoId: repoA.repoId,
        expectedOwnedWorktreeIds: [wtA1, createdWorktreeId],
        relaunch: () => session.launch(),
        closeApp: (app) => session.close(app)
      })
    }
  } finally {
    await session.dispose(currentApp)
    cleanupTestRepository(repoAPath)
    cleanupTestRepository(repoBPath)
  }
})

test('@golden multi-window tab-window journey: pop tab out of popped-out workspace, split, move workspace back, type through moves, close back to strip, quit and restore', async (// oxlint-disable-next-line no-empty-pattern -- manages its own restart session and repo
{}, testInfo) => {
  // Stage 2 golden spans two full Electron launches: nested tab pop-out, split inside tab window,
  // workspace move-back, live PTY echo across each move, strip-order return on close, and relaunch restore.
  test.setTimeout(240_000)

  const repoPath = createSeededTestRepo({ publishPath: false })
  const session = createRestartSession(testInfo)
  let currentApp: ElectronApplication | undefined

  try {
    const firstLaunch = await session.launch()
    currentApp = firstLaunch.app
    const mainPage = firstLaunch.page
    await waitForSessionReady(mainPage)
    await dismissSetupScriptPrompts(mainPage)

    const repo = await attachGitRepo(mainPage, repoPath, 2)
    const wt1 = repo.primaryWorktreeId
    const wt2 = repo.worktreeIds.find((id) => id !== wt1)!
    expect(wt2).toBeTruthy()

    // Pop out wt1 into a workspace window so step 1 pops a tab out of a popped-out workspace (N4).
    const wsWindowKey = await claimNewWindow(mainPage, {
      kind: 'workspace',
      hostId: 'local',
      workspaceKey: wt1
    })
    const wsPage = await findPageByWindowKey(currentApp, wsWindowKey)
    await wsPage.waitForLoadState('domcontentloaded')
    await waitForSessionReady(wsPage)
    await expect(wsPage.getByTestId('titlebar-move-back')).toBeVisible({ timeout: 20_000 })

    // Build a 3-tab strip [tabA, tabB, tabC] in one group inside the workspace window.
    const tabA = await createTerminalTabAndEcho(wsPage, wt1, 'mw-t3-a0', '-ok')
    const pidA = await readShellPidInTerminal(wsPage, tabA.ptyId, 'MW_T3_PIDA_INIT')
    const tabB = await createTerminalTabAndEcho(wsPage, wt1, 'mw-t3-b0', '-ok')
    const pidB = await readShellPidInTerminal(wsPage, tabB.ptyId, 'MW_T3_PIDB_INIT')
    const tabC = await createTerminalTabAndEcho(wsPage, wt1, 'mw-t3-c0', '-ok')

    const initialOrder = await wsPage.evaluate((id) => {
      const groups = window.__store?.getState().groupsByWorktree[id] ?? []
      return groups.length === 1 ? groups[0]!.tabOrder : null
    }, wt1)
    expect(initialOrder).not.toBeNull()
    expect(initialOrder!.indexOf(tabA.unifiedTabId)).toBeGreaterThanOrEqual(0)
    expect(initialOrder!.indexOf(tabB.unifiedTabId)).toBeGreaterThan(
      initialOrder!.indexOf(tabA.unifiedTabId)
    )
    expect(initialOrder!.indexOf(tabC.unifiedTabId)).toBeGreaterThan(
      initialOrder!.indexOf(tabB.unifiedTabId)
    )

    // 1. Pop tabB out of the popped-out workspace into a tab window while tabB streams output (N4).
    await startInFlightTerminalSequence({
      page: wsPage,
      worktreeId: wt1,
      terminalTabId: tabB.terminalTabId,
      ptyId: tabB.ptyId,
      prefix: 'mw-t3-pop',
      count: 100,
      intervalMs: 40
    })
    const tabWindowKey = await claimNewWindow(wsPage, {
      kind: 'tab',
      hostId: 'local',
      workspaceKey: wt1,
      tabId: tabB.unifiedTabId
    })
    const tabPage = await waitForTabWindowPage(currentApp, tabWindowKey)
    await assertNothingShownTwice(currentApp, 3, 'after popping tabB out of workspace window')
    await assertInFlightSequenceIntact({
      page: tabPage,
      worktreeId: wt1,
      terminalTabId: tabB.terminalTabId,
      prefix: 'mw-t3-pop',
      count: 100,
      label: 'tabB mid-pop-out stream'
    })

    // Cross-window overview reports tabB to the workspace window and tabA/tabC to the tab window.
    const hiddenFromWs = await wsPage.evaluate(
      async () => (await window.api.ownership?.listOtherWindowTabs?.()) ?? []
    )
    expect(
      hiddenFromWs.some(
        (entry) => entry.tabId === tabB.unifiedTabId && entry.windowKey === tabWindowKey
      )
    ).toBe(true)
    const hiddenFromTab = await tabPage.evaluate(
      async () => (await window.api.ownership?.listOtherWindowTabs?.()) ?? []
    )
    expect(
      hiddenFromTab.some(
        (entry) => entry.tabId === tabA.unifiedTabId && entry.windowKey === wsWindowKey
      )
    ).toBe(true)

    await assertTabLiveAndEcho({
      page: tabPage,
      worktreeId: wt1,
      terminalTabId: tabB.terminalTabId,
      expectedPtyId: tabB.ptyId,
      expectedPid: pidB,
      pidTag: 'MW_T3_PIDB_POP',
      echoPrefix: 'mw-t3-b1',
      echoSuffix: '-ok',
      expectedMarkers: ['mw-t3-b0-ok', 'mw-t3-b1-ok'],
      label: 'tabB after pop-out'
    })
    await assertTabLiveAndEcho({
      page: wsPage,
      worktreeId: wt1,
      terminalTabId: tabA.terminalTabId,
      expectedPtyId: tabA.ptyId,
      expectedPid: pidA,
      pidTag: 'MW_T3_PIDA_POP',
      echoPrefix: 'mw-t3-a1',
      echoSuffix: '-ok',
      expectedMarkers: ['mw-t3-a0-ok', 'mw-t3-a1-ok'],
      label: 'tabA after pop-out'
    })

    // 2. Split inside the tab window: new group joins the tab window's claim (S7).
    const splitTab = await splitTerminalInTabWindow(tabPage, wt1, tabB.unifiedTabId)
    const pidSplit = await readShellPidInTerminal(tabPage, splitTab.ptyId, 'MW_T3_PIDSPLIT_INIT')
    await execInTerminal(tabPage, splitTab.ptyId, splitMarkerEchoCommand('mw-t3-s1', '-ok'))
    await assertTerminalMarkersExactlyOnce(tabPage, ['mw-t3-s1-ok'], 'split tab inside tab window')
    await assertNothingShownTwice(currentApp, 3, 'after splitting inside tab window')

    // 3. Move the workspace back to main while the tab window stays open and tabA streams output (N5).
    await startInFlightTerminalSequence({
      page: wsPage,
      worktreeId: wt1,
      terminalTabId: tabA.terminalTabId,
      ptyId: tabA.ptyId,
      prefix: 'mw-t3-wsb',
      count: 100,
      intervalMs: 40
    })
    await wsPage.getByTestId('titlebar-move-back').click()
    const ownershipAfterWsBack = await assertNothingShownTwice(
      currentApp,
      2,
      'after moving workspace back to main while tab window stays open'
    )
    const wt1Identity = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, wt1)
    expect(ownershipAfterWsBack.ownerByWorkspace[wt1Identity] ?? 'main').toBe('main')
    expect(
      ownershipAfterWsBack.splitByWorkspace?.[wt1Identity]?.some(
        (entry) => entry.windowKey === tabWindowKey
      )
    ).toBe(true)
    await assertInFlightSequenceIntact({
      page: mainPage,
      worktreeId: wt1,
      terminalTabId: tabA.terminalTabId,
      prefix: 'mw-t3-wsb',
      count: 100,
      label: 'tabA mid-workspace-move-back stream'
    })

    // 4. Type into terminals in both the tab window and main after workspace move-back.
    await assertTabLiveAndEcho({
      page: tabPage,
      worktreeId: wt1,
      terminalTabId: tabB.terminalTabId,
      expectedPtyId: tabB.ptyId,
      expectedPid: pidB,
      pidTag: 'MW_T3_PIDB_WSBACK',
      echoPrefix: 'mw-t3-b2',
      echoSuffix: '-ok',
      expectedMarkers: ['mw-t3-b0-ok', 'mw-t3-b1-ok', 'mw-t3-b2-ok'],
      label: 'tabB after workspace moved back'
    })
    await assertTabLiveAndEcho({
      page: tabPage,
      worktreeId: wt1,
      terminalTabId: splitTab.terminalTabId,
      expectedPtyId: splitTab.ptyId,
      expectedPid: pidSplit,
      pidTag: 'MW_T3_PIDSPLIT_WSBACK',
      echoPrefix: 'mw-t3-s2',
      echoSuffix: '-ok',
      expectedMarkers: ['mw-t3-s1-ok', 'mw-t3-s2-ok'],
      label: 'split tab after workspace moved back'
    })
    await assertTabLiveAndEcho({
      page: mainPage,
      worktreeId: wt1,
      terminalTabId: tabA.terminalTabId,
      expectedPtyId: tabA.ptyId,
      expectedPid: pidA,
      pidTag: 'MW_T3_PIDA_WSBACK',
      echoPrefix: 'mw-t3-a2',
      echoSuffix: '-ok',
      expectedMarkers: ['mw-t3-a0-ok', 'mw-t3-a1-ok', 'mw-t3-a2-ok'],
      label: 'tabA back in main'
    })

    // 5. Close the split tab inside the tab window, then close the tab window so tabB returns to its old strip and place (S8).
    await closeSplitTabAndWaitRetired({
      tabPage,
      worktreeId: wt1,
      workspaceIdentity: wt1Identity,
      windowKey: tabWindowKey,
      unifiedTabId: splitTab.unifiedTabId,
      ptyId: splitTab.ptyId
    })

    await startInFlightTerminalSequence({
      page: tabPage,
      worktreeId: wt1,
      terminalTabId: tabB.terminalTabId,
      ptyId: tabB.ptyId,
      prefix: 'mw-t3-cls',
      count: 80,
      intervalMs: 40
    })
    await closeWindowByKey(currentApp, tabWindowKey)
    await assertNothingShownTwice(currentApp, 1, 'after closing tab window back to main')
    await assertInFlightSequenceIntact({
      page: mainPage,
      worktreeId: wt1,
      terminalTabId: tabB.terminalTabId,
      prefix: 'mw-t3-cls',
      count: 80,
      label: 'tabB mid-close-return stream'
    })

    await expect
      .poll(
        () =>
          mainPage.evaluate(
            ({ ws, aId, bId, cId }) => {
              const groups = window.__store?.getState().groupsByWorktree[ws] ?? []
              if (groups.length !== 1) {
                return false
              }
              const order = groups[0]!.tabOrder
              const iA = order.indexOf(aId)
              return iA !== -1 && order.indexOf(bId) === iA + 1 && order.indexOf(cId) === iA + 2
            },
            { ws: wt1, aId: tabA.unifiedTabId, bId: tabB.unifiedTabId, cId: tabC.unifiedTabId }
          ),
        { timeout: 20_000, message: 'tabB did not return to its original strip and place' }
      )
      .toBe(true)

    await assertTabLiveAndEcho({
      page: mainPage,
      worktreeId: wt1,
      terminalTabId: tabB.terminalTabId,
      expectedPtyId: tabB.ptyId,
      expectedPid: pidB,
      pidTag: 'MW_T3_PIDB_MAIN',
      echoPrefix: 'mw-t3-b3',
      echoSuffix: '-ok',
      expectedMarkers: ['mw-t3-b0-ok', 'mw-t3-b1-ok', 'mw-t3-b2-ok', 'mw-t3-b3-ok'],
      label: 'tabB back in main origin strip'
    })

    // 6. Pop out two tab windows (one split, one single-group on wt2), quit, and relaunch to verify restore.
    const wt2Tab = await createTerminalTabAndEcho(mainPage, wt2, 'mw-t3-wt2', '-ok')
    const restoreTabWin1Key = await claimNewWindow(mainPage, {
      kind: 'tab',
      hostId: 'local',
      workspaceKey: wt1,
      tabId: tabB.unifiedTabId
    })
    const restoreTabWin1Page = await waitForTabWindowPage(currentApp, restoreTabWin1Key)
    await activateTerminalTabInWorkspace(restoreTabWin1Page, wt1, tabB.terminalTabId)
    await waitForActiveTerminalManager(restoreTabWin1Page, 30_000)
    expect(await waitForActivePanePtyId(restoreTabWin1Page, 30_000)).toBe(tabB.ptyId)
    const restoreSplitTab = await splitTerminalInTabWindow(
      restoreTabWin1Page,
      wt1,
      tabB.unifiedTabId
    )
    await activateTerminalTabInWorkspace(restoreTabWin1Page, wt1, restoreSplitTab.terminalTabId)
    await execInTerminal(
      restoreTabWin1Page,
      restoreSplitTab.ptyId,
      splitMarkerEchoCommand('mw-t3-rs', '-ok')
    )
    // Focus can settle on the other half of the split, so read the terminal that was typed into.
    await expect
      .poll(() => getTerminalContentForPtyId(restoreTabWin1Page, restoreSplitTab.ptyId, 4000), {
        timeout: 20_000
      })
      .toContain('mw-t3-rs-ok')

    const restoreTabWin2Key = await claimNewWindow(mainPage, {
      kind: 'tab',
      hostId: 'local',
      workspaceKey: wt2,
      tabId: wt2Tab.unifiedTabId
    })
    await waitForTabWindowPage(currentApp, restoreTabWin2Key)
    await assertNothingShownTwice(currentApp, 3, 'before quit with two tab windows')

    await quitAppPreservingWindowList(currentApp)
    await session.close(currentApp)
    currentApp = undefined

    const secondLaunch = await session.launch()
    currentApp = secondLaunch.app
    const restoredMainPage = secondLaunch.page
    await waitForSessionReady(restoredMainPage)
    const restoredTabWin1Page = await waitForTabWindowPage(currentApp, restoreTabWin1Key, 45_000)
    const restoredTabWin2Page = await waitForTabWindowPage(currentApp, restoreTabWin2Key, 45_000)
    await assertNothingShownTwice(currentApp, 3, 'after relaunching with two restored tab windows')

    // Assert exact restored group/tab placement, scrollback integrity, and live typing after relaunch (J1, J2, J6).
    await assertRestoredTabWindowJourneyState({
      app: currentApp,
      restoredMainPage,
      restoredTabWin1Page,
      restoredTabWin2Page,
      wt1,
      wt2,
      expectedMainWt1Order: initialOrder!.filter((id) => id !== tabB.unifiedTabId),
      tabA,
      tabB,
      tabC,
      restoreSplitTab,
      wt2Tab
    })
  } finally {
    await session.dispose(currentApp)
    cleanupTestRepository(repoPath)
  }
})

test('@golden multi-window pane move: browser (D6 session), emulator pane, and terminal PID/scrollback across pop-out and move back', async (// oxlint-disable-next-line no-empty-pattern -- manages its own session, repo, and fixture server
{}, testInfo) => {
  // Multi-window pane move spans launching a workspace pop-out, live browser navigations, emulator overlay transfer, and move-back verification.
  test.setTimeout(240_000)

  const repoPath = createSeededTestRepo({ publishPath: false })
  const server = await startMoveFixtureServer()
  const session = createRestartSession(testInfo)
  let currentApp: ElectronApplication | undefined

  try {
    const launched = await session.launch()
    currentApp = launched.app
    const mainPage = launched.page
    await waitForSessionReady(mainPage)
    await dismissSetupScriptPrompts(mainPage)

    const repo = await attachGitRepo(mainPage, repoPath, 2)
    const wt1 = repo.primaryWorktreeId
    const wt2 = repo.worktreeIds.find((id) => id !== wt1)!
    expect(wt2).toBeTruthy()

    // 1. Live terminal in wt1: record PTY id, shell PID, and initial scrollback.
    const terminal = await ensureTerminalAndTypeMarker(mainPage, wt1, 'mw-move-sb1', '-ok')
    const initialShellPid = await readShellPidInTerminal(mainPage, terminal.ptyId, 'MW_PID_MAIN')

    // 2. Live emulator pane in wt1 (opened through the real tab-bar create menu so main's layout owns it).
    await mainPage.evaluate(async (wt) => {
      const store = window.__store!.getState()
      await store.updateSettings({ mobileEmulatorEnabled: true })
      store.setActiveView('terminal')
      store.setActiveWorktree(wt)
    }, wt1)
    await mainPage
      .locator('button[data-contextual-tour-target="tab-create-menu"]:visible')
      .first()
      .click()
    await mainPage.locator('[data-create-row-item="mobile-emulator"]:visible').first().click()
    let simulatorTabId: string | null = null
    await expect
      .poll(
        async () => {
          simulatorTabId = await mainPage.evaluate((wt) => {
            const tabs = window.__store?.getState().unifiedTabsByWorktree[wt] ?? []
            return tabs.find((tab) => tab.contentType === 'simulator')?.id ?? null
          }, wt1)
          return simulatorTabId
        },
        { timeout: 20_000, message: 'Simulator tab did not appear in main layout after menu click' }
      )
      .not.toBeNull()
    const mainEmulatorPane = mainPage.locator('[data-emulator-pane]:visible').first()
    await expect(mainEmulatorPane).toBeVisible({ timeout: 20_000 })
    const mainEmulatorBox = await mainEmulatorPane.boundingBox()
    expect(mainEmulatorBox?.width ?? 0).toBeGreaterThan(100)
    expect(mainEmulatorBox?.height ?? 0).toBeGreaterThan(100)

    // 3. Live browser pane in wt1: load step 1, navigate to step 2, set cookie + localStorage + ephemeral JS marker.
    const url1 = server.url(1)
    const url2 = server.url(2)
    const url3 = server.url(3)
    const { browserTabId, browserPageId } = await mainPage.evaluate(
      ({ wt, url }) => {
        const store = window.__store!.getState()
        const tab = store.createBrowserTab(wt, url)
        const pageId = tab.activePageId ?? store.browserPagesByWorkspace[tab.id]?.[0]?.id ?? tab.id
        return { browserTabId: tab.id, browserPageId: pageId }
      },
      { wt: wt1, url: url1 }
    )
    await activateBrowserTabInWorkspace(mainPage, wt1, browserTabId)
    await waitForBrowserGuestReady(mainPage, browserTabId, browserPageId, url1)

    await evalInBrowserGuest(
      mainPage,
      browserTabId,
      `location.href = ${JSON.stringify(url2)}; true`
    )
    const mainGuestWcId1 = await waitForBrowserGuestReady(
      mainPage,
      browserTabId,
      browserPageId,
      url2
    )
    await waitForStoreBrowserUrl(mainPage, browserTabId, url2)

    await evalInBrowserGuest(
      mainPage,
      browserTabId,
      `document.cookie = 'mw_cookie=alive_across_move; path=/; max-age=3600';
       localStorage.setItem('mw_ls', 'alive_across_move');
       window.__mwEphemeral = 'main-only';
       true`
    )
    expect(
      await evalInBrowserGuest<{ cookie: string; ls: string | null; ephemeral: unknown }>(
        mainPage,
        browserTabId,
        `({ cookie: document.cookie, ls: localStorage.getItem('mw_ls'), ephemeral: window.__mwEphemeral })`
      )
    ).toEqual({
      cookie: 'mw_cookie=alive_across_move',
      ls: 'alive_across_move',
      ephemeral: 'main-only'
    })

    await assertNothingShownTwice(
      currentApp,
      1,
      'before popping out wt1 with browser/emulator/terminal'
    )

    // 4. Pop out wt1 into a new workspace window.
    const popoutWindowKey = await claimNewWindow(mainPage, {
      kind: 'workspace',
      hostId: 'local',
      workspaceKey: wt1
    })
    const popoutPage = await findPageByWindowKey(currentApp, popoutWindowKey)
    await popoutPage.waitForLoadState('domcontentloaded')
    await waitForSessionReady(popoutPage)
    await expect(popoutPage.getByTestId('titlebar-move-back')).toBeVisible({
      timeout: 20_000
    })

    // Main's old browser guest must be disposed and nothing duplicated across windows.
    await expect(mainPage.locator('webview')).toHaveCount(0, { timeout: 20_000 })
    await expect(mainPage.locator('[data-emulator-pane]')).toHaveCount(0, { timeout: 20_000 })
    await waitForWebContentsDestroyed(currentApp, mainGuestWcId1)
    await assertNothingShownTwice(currentApp, 2, 'after popping out wt1')

    // 5. Verify browser pane in pop-out (D6): same URL, cookies & localStorage kept, fresh guest (reloaded).
    await activateBrowserTabInWorkspace(popoutPage, wt1, browserTabId)
    const popoutGuestWcId = await waitForBrowserGuestReady(
      popoutPage,
      browserTabId,
      browserPageId,
      url2
    )
    expect(popoutGuestWcId).not.toBe(mainGuestWcId1)
    const popoutBrowserState = await evalInBrowserGuest<{
      cookie: string
      ls: string | null
      ephemeral: unknown
    }>(
      popoutPage,
      browserTabId,
      `({ cookie: document.cookie, ls: localStorage.getItem('mw_ls'), ephemeral: window.__mwEphemeral ?? null })`
    )
    expect(popoutBrowserState.cookie).toContain('mw_cookie=alive_across_move')
    expect(popoutBrowserState.ls).toBe('alive_across_move')
    // D6: moving across BrowserWindows creates a fresh <webview> guest, so ephemeral JS globals reset.
    expect(popoutBrowserState.ephemeral).toBeNull()

    // Navigate inside pop-out to step 3 and write new cookie + localStorage before moving back.
    await evalInBrowserGuest(
      popoutPage,
      browserTabId,
      `location.href = ${JSON.stringify(url3)}; true`
    )
    await waitForBrowserGuestReady(popoutPage, browserTabId, browserPageId, url3)
    await waitForStoreBrowserUrl(popoutPage, browserTabId, url3)
    await evalInBrowserGuest(
      popoutPage,
      browserTabId,
      `document.cookie = 'mw_cookie_popout=from_popout; path=/; max-age=3600';
       localStorage.setItem('mw_ls_popout', 'from_popout');
       true`
    )
    expect(
      await evalInBrowserGuest<{ cookie: string; lsPopout: string | null }>(
        popoutPage,
        browserTabId,
        `({ cookie: document.cookie, lsPopout: localStorage.getItem('mw_ls_popout') })`
      )
    ).toEqual({
      cookie: expect.stringContaining('mw_cookie_popout=from_popout'),
      lsPopout: 'from_popout'
    })

    // 6. Verify emulator pane in pop-out (survives > 1.5 s past main's unmount grace window).
    await activateSimulatorTabInWorkspace(popoutPage, wt1, simulatorTabId!)
    const popoutEmulatorPane = popoutPage.locator('[data-emulator-pane]:visible').first()
    await expect(popoutEmulatorPane).toBeVisible({ timeout: 20_000 })
    const popoutEmulatorBox = await popoutEmulatorPane.boundingBox()
    expect(popoutEmulatorBox?.width ?? 0).toBeGreaterThan(100)
    expect(popoutEmulatorBox?.height ?? 0).toBeGreaterThan(100)

    // 7. Verify terminal in pop-out keeps the exact same PTY, live shell PID, and scrollback.
    await activateTerminalTabInWorkspace(popoutPage, wt1, terminal.tabId)
    await waitForActiveTerminalManager(popoutPage, 30_000)
    const popoutPtyId = await waitForActivePanePtyId(popoutPage, 30_000)
    expect(popoutPtyId).toBe(terminal.ptyId)
    await waitForTerminalOutput(popoutPage, 'mw-move-sb1-ok', 20_000)
    const popoutShellPid = await readShellPidInTerminal(popoutPage, popoutPtyId, 'MW_PID_POPOUT')
    expect(popoutShellPid).toBe(initialShellPid)
    await execInTerminal(popoutPage, popoutPtyId, splitMarkerEchoCommand('mw-move-sb2', '-ok'))
    await waitForTerminalOutput(popoutPage, 'mw-move-sb2-ok', 20_000)

    await assertNothingShownTwice(currentApp, 2, 'before moving wt1 back to main')

    // 8. Move wt1 back to main via the workspace window's "Move back" button.
    await popoutPage.getByTestId('titlebar-move-back').click()
    await waitForWebContentsDestroyed(currentApp, popoutGuestWcId)
    const ownershipBackInMain = await assertNothingShownTwice(
      currentApp,
      1,
      'after moving wt1 back to main'
    )
    expect(
      ownershipBackInMain.ownerByWorkspace[workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, wt1)] ??
        'main'
    ).toBe('main')

    // 9. Verify browser pane back in main: retains step 3 URL navigated in pop-out, plus both cookies & localStorage.
    await activateBrowserTabInWorkspace(mainPage, wt1, browserTabId)
    const mainGuestWcId2 = await waitForBrowserGuestReady(
      mainPage,
      browserTabId,
      browserPageId,
      url3
    )
    expect(mainGuestWcId2).not.toBe(popoutGuestWcId)
    expect(mainGuestWcId2).not.toBe(mainGuestWcId1)
    const returnedBrowserState = await evalInBrowserGuest<{
      cookie: string
      lsMain: string | null
      lsPopout: string | null
    }>(
      mainPage,
      browserTabId,
      `({ cookie: document.cookie, lsMain: localStorage.getItem('mw_ls'), lsPopout: localStorage.getItem('mw_ls_popout') })`
    )
    expect(returnedBrowserState.cookie).toContain('mw_cookie=alive_across_move')
    expect(returnedBrowserState.cookie).toContain('mw_cookie_popout=from_popout')
    expect(returnedBrowserState.lsMain).toBe('alive_across_move')
    expect(returnedBrowserState.lsPopout).toBe('from_popout')

    // 10. Verify emulator pane back in main.
    await activateSimulatorTabInWorkspace(mainPage, wt1, simulatorTabId!)
    const returnedEmulatorPane = mainPage.locator('[data-emulator-pane]:visible').first()
    await expect(returnedEmulatorPane).toBeVisible({ timeout: 20_000 })
    const returnedEmulatorBox = await returnedEmulatorPane.boundingBox()
    expect(returnedEmulatorBox?.width ?? 0).toBeGreaterThan(100)
    expect(returnedEmulatorBox?.height ?? 0).toBeGreaterThan(100)

    // 11. Verify terminal back in main: same PTY, same shell PID, both scrollback markers intact.
    await activateTerminalTabInWorkspace(mainPage, wt1, terminal.tabId)
    await waitForActiveTerminalManager(mainPage, 30_000)
    const returnedPtyId = await waitForActivePanePtyId(mainPage, 30_000)
    expect(returnedPtyId).toBe(terminal.ptyId)
    await waitForTerminalOutput(mainPage, 'mw-move-sb1-ok', 20_000)
    await waitForTerminalOutput(mainPage, 'mw-move-sb2-ok', 20_000)
    const returnedShellPid = await readShellPidInTerminal(mainPage, returnedPtyId, 'MW_PID_RETURN')
    expect(returnedShellPid).toBe(initialShellPid)

    await assertNothingShownTwice(currentApp, 1, 'after verifying all panes back in main')
  } finally {
    await session.dispose(currentApp)
    await server.close()
    cleanupTestRepository(repoPath)
  }
})

test('@golden multi-window bot pop-out journey: pop out bot with running worker, chat in Home, open worker, pop side chat tab, CLI --focus, move back, close tab, quit and restore', async (// oxlint-disable-next-line no-empty-pattern -- manages its own restart session, repo, and stub bin
{}, testInfo) => {
  // Multi-window bot golden spans two full Electron launches (bot pop-out, Home Chat turn, worker open, side chat tab pop-out, CLI --focus, move-back, close, quit+restore).
  test.setTimeout(300_000)
  await runMultiWindowBotPopoutJourney(testInfo)
})
