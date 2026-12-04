import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, type ElectronApplication, type Page } from '@stablyai/playwright-test'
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
import { waitForPtyShellEcho } from '../terminal/lifecycle/terminal-pty-readiness'
import { createSeededTestRepo } from '../workspaces/repository-fixtures/seeded-test-repo'
import { cleanupTestRepository } from '../global-teardown'
import { dismissSetupScriptPrompts } from '../workspaces/sidebar/sidebar-setup-prompt'
import {
  assertNothingShownTwice,
  attachGitRepo,
  findPageByWindowKey,
  quitAppPreservingWindowList
} from './helpers/multi-window-golden-assertions'
import {
  activateBrowserTabInWorkspace,
  evalInBrowserGuest,
  readShellPidInTerminal,
  startMoveFixtureServer,
  waitForBrowserGuestReady,
  waitForStoreBrowserUrl,
  waitForWebContentsDestroyed
} from './helpers/multi-window-pane-move-probes'

async function ensureTerminalAndTypeMarker(
  page: Page,
  worktreeId: string,
  prefix: string,
  suffix: string
): Promise<{ tabId: string; ptyId: string }> {
  const tabId = await page.evaluate((id) => {
    const store = window.__store!.getState()
    store.setActiveView('terminal')
    store.setActiveWorktree(id)
    const tabs = store.tabsByWorktree[id] ?? []
    if (tabs.length === 0) {
      const created = store.createTab(id)
      store.setActiveTab(created.id)
      return created.id
    }
    const targetId = store.activeTabId ?? tabs[0]!.id
    store.setActiveTab(targetId)
    return targetId
  }, worktreeId)

  await waitForActiveTerminalManager(page, 30_000)
  const ptyId = await waitForActivePanePtyId(page, 30_000)
  await waitForPtyShellEcho(page, ptyId, 20_000)
  await execInTerminal(page, ptyId, splitMarkerEchoCommand(prefix, suffix))
  await waitForTerminalOutput(page, `${prefix}${suffix}`)
  return { tabId, ptyId }
}

async function assertRestoredTerminal(
  page: Page,
  worktreeId: string,
  expectedTabId: string,
  expectedOutput: string
): Promise<void> {
  await page.evaluate((id) => {
    const store = window.__store!.getState()
    store.setActiveView('terminal')
    store.setActiveWorktree(id)
  }, worktreeId)

  await expect
    .poll(
      () =>
        page.evaluate(
          ({ id, tabId }) => {
            const tabs = window.__store?.getState().tabsByWorktree[id] ?? []
            return tabs.some((tab) => tab.id === tabId)
          },
          { id: worktreeId, tabId: expectedTabId }
        ),
      {
        timeout: 20_000,
        message: `Restored terminal tab "${expectedTabId}" missing from worktree "${worktreeId}"`
      }
    )
    .toBe(true)

  await page.evaluate(
    ({ id, tabId }) => {
      const store = window.__store!.getState()
      store.setActiveView('terminal')
      store.setActiveWorktree(id)
      store.setActiveTab(tabId)
    },
    { id: worktreeId, tabId: expectedTabId }
  )

  await waitForActiveTerminalManager(page, 30_000)
  const restoredPtyId = await waitForActivePanePtyId(page, 30_000)
  expect(restoredPtyId).toBeTruthy()
  await waitForTerminalOutput(page, expectedOutput, 30_000)
}

async function assertReadmeDraftInStoreAndEditor(
  page: Page,
  worktreeId: string,
  readmePath: string,
  sentinel: string,
  label: string
): Promise<void> {
  // Visiting the workspace activates its frame-drawn tabs, openFiles, and editorDrafts in Zustand.
  await page.evaluate((id) => {
    window.__store!.getState().setActiveWorktree(id)
  }, worktreeId)

  let readmeFileId: string | null = null
  await expect
    .poll(
      async () => {
        readmeFileId = await page.evaluate(
          ({ id, filePath, expected }) => {
            const state = window.__store?.getState()
            if (!state) {
              return null
            }
            const file = state.openFiles.find(
              (entry) => entry.worktreeId === id && entry.filePath === filePath
            )
            if (!file) {
              return null
            }
            const draft = state.editorDrafts[file.id]
            return typeof draft === 'string' && draft.includes(expected) ? file.id : null
          },
          { id: worktreeId, filePath: readmePath, expected: sentinel }
        )
        return readmeFileId
      },
      { timeout: 20_000, message: `Unsaved README.md draft missing in store (${label})` }
    )
    .not.toBeNull()

  await page.evaluate(
    ({ id, fileId }) => {
      const store = window.__store!.getState()
      store.setActiveWorktree(id)
      store.setActiveFile(fileId, id)
    },
    { id: worktreeId, fileId: readmeFileId! }
  )
  await expect(page.locator('.rich-markdown-editor')).toContainText(sentinel, { timeout: 20_000 })
}

async function claimNewWindow(
  page: Page,
  item:
    | { kind: 'project'; hostId: 'local'; repoId: string }
    | { kind: 'workspace'; hostId: 'local'; workspaceKey: string }
): Promise<string> {
  const result = await page.evaluate(async (claimItem) => {
    const response = await window.api.runtime.call({
      method: 'window.claim',
      params: { item: claimItem, target: 'new-window', cause: 'user', select: true }
    })
    const raw =
      response && typeof response === 'object' && 'result' in response ? response.result : null
    if (
      raw &&
      typeof raw === 'object' &&
      'ok' in raw &&
      raw.ok === true &&
      'windowKey' in raw &&
      typeof raw.windowKey === 'string'
    ) {
      return { ok: true as const, windowKey: raw.windowKey }
    }
    return { ok: false as const, raw }
  }, item)
  expect(result.ok, `window.claim failed: ${JSON.stringify(result)}`).toBe(true)
  if (!result.ok) {
    throw new Error(`window.claim failed: ${JSON.stringify(result)}`)
  }
  return result.windowKey
}

test('@golden multi-window journey: pop out project and workspace, type, create worktree, close preserving drafts, quit and restore', async (// oxlint-disable-next-line no-empty-pattern -- manages its own restart session and repos
{}, testInfo) => {
  // Multi-window golden spans two full Electron launches (pop-out, terminal echo, worktree create, draft transfer, quit+restore).
  test.setTimeout(240_000)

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
        `[data-project-window-header][data-project-window-repo-id="${repoA.repoId}"]`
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
    await expect(workspacePage.getByTestId('workspace-window-move-back')).toBeVisible({
      timeout: 20_000
    })
    await expect(workspacePage.locator('[data-sidebar-header-actions]')).toHaveCount(0)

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
    const projectHeader = projectPage.locator(
      `[data-project-window-header][data-project-window-repo-id="${repoA.repoId}"]`
    )
    await projectHeader.getByRole('button', { name: /New workspace in/i }).click()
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
    await currentApp.evaluate(async ({ BrowserWindow }, targetKey) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (win.isDestroyed()) {
          continue
        }
        const key = await win.webContents
          .executeJavaScript('window.api?.ownership?.windowKey ?? "main"')
          .catch(() => null)
        if (key === targetKey) {
          win.close()
          return
        }
      }
      throw new Error(`Pop-out window "${targetKey}" not found to close`)
    }, workspaceWindowKey)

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
        `[data-project-window-header][data-project-window-repo-id="${repoA.repoId}"]`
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
  } finally {
    await session.dispose(currentApp)
    cleanupTestRepository(repoAPath)
    cleanupTestRepository(repoBPath)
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

    // 2. Live emulator pane in wt1 (enabled in settings so its overlay mounts and transfers).
    const simulatorTabId = await mainPage.evaluate((wt) => {
      const store = window.__store!
      store.setState((state) => ({
        settings: {
          ...state.settings!,
          mobileEmulatorEnabled: true
        }
      }))
      const refreshed = store.getState()
      refreshed.setActiveView('terminal')
      refreshed.setActiveWorktree(wt)
      const tab = refreshed.createUnifiedTab(wt, 'simulator', {
        label: 'Mobile Emulator',
        recordInteraction: false
      })
      refreshed.activateTab(tab.id)
      return tab.id
    }, wt1)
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
    await expect(popoutPage.getByTestId('workspace-window-move-back')).toBeVisible({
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
    await popoutPage.evaluate(
      ({ wt, tabId }) => {
        const store = window.__store!.getState()
        store.setActiveView('terminal')
        store.setActiveWorktree(wt)
        store.activateTab(tabId)
      },
      { wt: wt1, tabId: simulatorTabId }
    )
    const popoutEmulatorPane = popoutPage.locator('[data-emulator-pane]:visible').first()
    await expect(popoutEmulatorPane).toBeVisible({ timeout: 20_000 })
    const popoutEmulatorBox = await popoutEmulatorPane.boundingBox()
    expect(popoutEmulatorBox?.width ?? 0).toBeGreaterThan(100)
    expect(popoutEmulatorBox?.height ?? 0).toBeGreaterThan(100)

    // 7. Verify terminal in pop-out keeps the exact same PTY, live shell PID, and scrollback.
    await popoutPage.evaluate(
      ({ wt, tabId }) => {
        const store = window.__store!.getState()
        store.setActiveView('terminal')
        store.setActiveWorktree(wt)
        store.setActiveTab(tabId)
      },
      { wt: wt1, tabId: terminal.tabId }
    )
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
    await popoutPage.getByTestId('workspace-window-move-back').click()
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
    await mainPage.evaluate(
      ({ wt, tabId }) => {
        const store = window.__store!.getState()
        store.setActiveView('terminal')
        store.setActiveWorktree(wt)
        store.activateTab(tabId)
      },
      { wt: wt1, tabId: simulatorTabId }
    )
    const returnedEmulatorPane = mainPage.locator('[data-emulator-pane]:visible').first()
    await expect(returnedEmulatorPane).toBeVisible({ timeout: 20_000 })
    const returnedEmulatorBox = await returnedEmulatorPane.boundingBox()
    expect(returnedEmulatorBox?.width ?? 0).toBeGreaterThan(100)
    expect(returnedEmulatorBox?.height ?? 0).toBeGreaterThan(100)

    // 11. Verify terminal back in main: same PTY, same shell PID, both scrollback markers intact.
    await mainPage.evaluate(
      ({ wt, tabId }) => {
        const store = window.__store!.getState()
        store.setActiveView('terminal')
        store.setActiveWorktree(wt)
        store.setActiveTab(tabId)
      },
      { wt: wt1, tabId: terminal.tabId }
    )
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
