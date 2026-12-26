import { expect, type ElectronApplication, type Page } from '@stablyai/playwright-test'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../../src/shared/window-ownership/window-claims'
import { waitForExit } from '../../desktop/electron-fixtures/electron-process-shutdown'
import { waitForSessionReady } from '../../desktop/renderer-probes/store'
import { waitForActivePanePtyId } from '../../terminal/input/terminal'
import { splitMarkerEchoCommand } from '../../terminal/input/terminal-marker-echo-command'
import {
  execInTerminal,
  waitForActiveTerminalManager,
  waitForTerminalOutput
} from '../../terminal/layout/terminal-pane-operations'
import { getTerminalContent } from '../../terminal/layout/terminal-pane-identity'
import { waitForPtyShellEcho } from '../../terminal/lifecycle/terminal-pty-readiness'
import { isValidGitRepo } from '../../workspaces/repository-fixtures/seeded-test-repo'
import { assertNothingShownTwice, findPageByWindowKey } from './multi-window-golden-assertions'
import {
  activateTerminalTabInWorkspace,
  readShellPidInTerminal
} from './multi-window-pane-move-probes'

export async function attachGitRepo(
  page: Page,
  repoPath: string,
  minWorktrees = 2
): Promise<{ repoId: string; primaryWorktreeId: string; worktreeIds: string[] }> {
  if (!isValidGitRepo(repoPath)) {
    throw new Error(`attachGitRepo: ${repoPath} is not a git repo`)
  }
  const repoId = await page.evaluate(async (targetPath) => {
    const result = await window.api.repos.add({ path: targetPath })
    if ('error' in result) {
      throw new Error(result.error)
    }
    return result.repo.id
  }, repoPath)

  await expect
    .poll(
      () =>
        page.evaluate(async (id) => {
          const store = window.__store
          if (!store) {
            return false
          }
          await store.getState().fetchRepos({ runtimeEnvironmentId: null, throwOnError: true })
          const repo = store.getState().repos.find((candidate) => candidate.id === id)
          if (!repo) {
            return false
          }
          await store.getState().updateRepo(repo.id, { externalWorktreeVisibility: 'show' })
          return true
        }, repoId),
      { timeout: 30_000, message: `Repo ${repoPath} did not load in store` }
    )
    .toBe(true)

  let worktrees: { id: string; isMainWorktree: boolean }[] = []
  await expect
    .poll(
      async () => {
        worktrees = await page.evaluate(async (id) => {
          const store = window.__store
          if (!store) {
            return []
          }
          await store.getState().fetchWorktrees(id)
          return (store.getState().worktreesByRepo[id] ?? []).map((wt) => ({
            id: wt.id,
            isMainWorktree: wt.isMainWorktree
          }))
        }, repoId)
        return worktrees.length
      },
      { timeout: 30_000, message: `Repo ${repoPath} did not surface ${minWorktrees} worktrees` }
    )
    .toBeGreaterThanOrEqual(minWorktrees)

  const primary = worktrees.find((wt) => wt.isMainWorktree) ?? worktrees[0]!
  return { repoId, primaryWorktreeId: primary.id, worktreeIds: worktrees.map((wt) => wt.id) }
}

/**
 * Windows show a close or move back before main has saved it, and until then main refuses the next move
 * with `busy`. Releasing nothing from main joins the same queue, so it answers once those have finished.
 */
async function waitForEarlierMovesToFinish(page: Page): Promise<void> {
  const settled = await page.evaluate(() =>
    window.api.runtime.call({ method: 'window.release', params: { windowKey: 'main' } })
  )
  expect(settled, 'earlier window moves never finished').toMatchObject({ result: { ok: true } })
}

export async function claimNewWindow(
  page: Page,
  item:
    | { kind: 'project'; hostId: 'local'; repoId: string }
    | { kind: 'workspace'; hostId: 'local'; workspaceKey: string }
    | { kind: 'bot'; hostId: 'local'; homeWorkspaceKey: string; botId: string }
    | { kind: 'tab'; hostId: 'local'; workspaceKey: string; tabId: string }
): Promise<string> {
  await waitForEarlierMovesToFinish(page)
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

export async function closeWindowByKey(app: ElectronApplication, targetKey: string): Promise<void> {
  await app.evaluate(async ({ BrowserWindow }, windowKey) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) {
        continue
      }
      const key = await win.webContents
        .executeJavaScript('window.api?.ownership?.windowKey ?? "main"')
        .catch(() => null)
      if (key === windowKey) {
        win.close()
        return
      }
    }
    throw new Error(`Window "${windowKey}" not found to close`)
  }, targetKey)
}

export async function waitForTabWindowPage(
  app: ElectronApplication,
  windowKey: string,
  timeout = 30_000
): Promise<Page> {
  const page = await findPageByWindowKey(app, windowKey, timeout)
  await page.waitForLoadState('domcontentloaded')
  await waitForSessionReady(page)
  await expect(page.getByTestId('titlebar-move-back')).toBeVisible({ timeout: 20_000 })
  return page
}

export async function createTerminalTabAndEcho(
  page: Page,
  worktreeId: string,
  prefix: string,
  suffix: string
): Promise<{ terminalTabId: string; unifiedTabId: string; ptyId: string }> {
  const terminalTabId = await page.evaluate((id) => {
    const store = window.__store!.getState()
    store.setActiveView('terminal')
    store.setActiveWorktree(id)
    const created = store.createTab(id)
    store.setActiveTab(created.id)
    return created.id
  }, worktreeId)

  let unifiedTabId: string | null = null
  await expect
    .poll(
      async () => {
        unifiedTabId = await page.evaluate(
          ({ id, termId }) => {
            const tabs = window.__store?.getState().unifiedTabsByWorktree[id] ?? []
            return (
              tabs.find((tab) => tab.contentType === 'terminal' && tab.entityId === termId)?.id ??
              null
            )
          },
          { id: worktreeId, termId: terminalTabId }
        )
        return unifiedTabId
      },
      { timeout: 20_000, message: `Unified tab for terminal "${terminalTabId}" never appeared` }
    )
    .not.toBeNull()

  await activateTerminalTabInWorkspace(page, worktreeId, terminalTabId)
  await waitForActiveTerminalManager(page, 30_000)
  const ptyId = await waitForActivePanePtyId(page, 30_000)
  await waitForPtyShellEcho(page, ptyId, 20_000)
  await execInTerminal(page, ptyId, splitMarkerEchoCommand(prefix, suffix))
  await waitForTerminalOutput(page, `${prefix}${suffix}`)
  return { terminalTabId, unifiedTabId: unifiedTabId!, ptyId }
}

export async function assertTerminalMarkersExactlyOnce(
  page: Page,
  markers: readonly string[],
  label: string
): Promise<void> {
  for (const marker of markers) {
    await waitForTerminalOutput(page, marker, 20_000, 32_000)
  }
  const content = await getTerminalContent(page, 32_000)
  for (const marker of markers) {
    const occurrences = content.split(marker).length - 1
    expect(occurrences, `Marker "${marker}" (${label}) count in terminal output`).toBe(1)
  }
}

export async function assertTabLiveAndEcho(args: {
  page: Page
  worktreeId: string
  terminalTabId: string
  expectedPtyId: string
  expectedPid: string
  pidTag: string
  echoPrefix: string
  echoSuffix: string
  expectedMarkers: readonly string[]
  label: string
}): Promise<void> {
  await activateTerminalTabInWorkspace(args.page, args.worktreeId, args.terminalTabId)
  await waitForActiveTerminalManager(args.page, 30_000)
  expect(await waitForActivePanePtyId(args.page, 30_000)).toBe(args.expectedPtyId)
  expect(await readShellPidInTerminal(args.page, args.expectedPtyId, args.pidTag)).toBe(
    args.expectedPid
  )
  await execInTerminal(
    args.page,
    args.expectedPtyId,
    splitMarkerEchoCommand(args.echoPrefix, args.echoSuffix)
  )
  await assertTerminalMarkersExactlyOnce(args.page, args.expectedMarkers, args.label)
}

/** Close main then close the last pop-out natively, relaunch, and assert the pop-out restores. */
export async function closeMainAndLastPopoutThenVerifyRestore(args: {
  app: ElectronApplication
  mainPage: Page
  popoutWindowKey: string
  repoId: string
  expectedOwnedWorktreeIds: readonly string[]
  relaunch: () => Promise<{ app: ElectronApplication; page: Page }>
  closeApp: (app: ElectronApplication) => Promise<void>
}): Promise<ElectronApplication> {
  let activeApp: ElectronApplication | undefined = args.app
  try {
    // Clear verified unsaved drafts in main so closing main does not pause on a Save prompt.
    await args.mainPage.evaluate(() => {
      const store = window.__store!.getState()
      for (const file of store.openFiles) {
        if (file.isDirty) {
          store.closeFile(file.id)
        }
      }
    })
    // closeFile drops a file only once the main process has closed its tab.
    await args.mainPage.waitForFunction(
      () => !window.__store!.getState().openFiles.some((file) => file.isDirty)
    )
    await closeWindowByKey(activeApp, 'main')
    await assertNothingShownTwice(activeApp, 1, 'after closing main window with pop-out still open')

    const exited = waitForExit(activeApp.process(), 30_000)
    await closeWindowByKey(activeApp, args.popoutWindowKey)
    expect(await exited, 'closing the last pop-out natively did not quit the app').toBe(true)
    await args.closeApp(activeApp)
    activeApp = undefined

    const relaunched = await args.relaunch()
    activeApp = relaunched.app
    await waitForSessionReady(relaunched.page)

    const restoredPopoutPage = await findPageByWindowKey(activeApp, args.popoutWindowKey, 45_000)
    await restoredPopoutPage.waitForLoadState('domcontentloaded')
    await waitForSessionReady(restoredPopoutPage)
    await expect(
      restoredPopoutPage.locator(
        `[data-scoped-window-sidebar][data-project-window-repo-id="${args.repoId}"]`
      )
    ).toBeVisible({ timeout: 20_000 })

    const ownership = await assertNothingShownTwice(
      activeApp,
      2,
      'after closing main then last pop-out natively and relaunching'
    )
    for (const worktreeId of args.expectedOwnedWorktreeIds) {
      expect(
        ownership.ownerByWorkspace[workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, worktreeId)]
      ).toBe(args.popoutWindowKey)
    }
    return activeApp
  } catch (error) {
    if (activeApp) {
      await args.closeApp(activeApp)
    }
    throw error
  }
}
