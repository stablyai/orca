import { expect, type ElectronApplication, type Page } from '@stablyai/playwright-test'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../../src/shared/window-ownership/window-claims'
import { isValidGitRepo } from '../../workspaces/repository-fixtures/seeded-test-repo'

export type OwnershipSnapshot = {
  readonly claims: readonly {
    readonly windowKey: string
    readonly claims: readonly {
      readonly kind: string
      readonly hostId: string
      readonly repoId?: string
      readonly workspaceKey?: string
    }[]
  }[]
  readonly ownerByWorkspace: Readonly<Record<string, string>>
}

type WindowRenderSnapshot = {
  readonly windowKey: string
  readonly windowKind: string
  readonly activeWorktreeId: string | null
  readonly drawnWorkspaces: readonly string[]
  readonly mountedTabIds: readonly string[]
  readonly mountedPtyIds: readonly string[]
  readonly openFileIds: readonly string[]
  readonly browserTabIds: readonly string[]
  readonly mountedWebviewTabIds: readonly string[]
  readonly emulatorTabIds: readonly string[]
}

export async function findPageByWindowKey(
  app: ElectronApplication,
  windowKey: string,
  timeout = 30_000
): Promise<Page> {
  let matched: Page | null = null
  await expect
    .poll(
      async () => {
        for (const page of app.windows()) {
          if (page.isClosed()) {
            continue
          }
          const key = await page
            .evaluate(() =>
              window.api?.ownership ? (window.api.ownership.windowKey ?? 'main') : null
            )
            .catch(() => null)
          if (key === windowKey) {
            matched = page
            return true
          }
        }
        return false
      },
      { timeout, message: `Window "${windowKey}" did not appear` }
    )
    .toBe(true)
  return matched!
}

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
  return {
    repoId,
    primaryWorktreeId: primary.id,
    worktreeIds: worktrees.map((wt) => wt.id)
  }
}

async function readWindowRenderSnapshot(page: Page): Promise<WindowRenderSnapshot | null> {
  if (page.isClosed()) {
    return null
  }
  return page
    .evaluate(() => {
      const store = window.__store?.getState()
      const windowKey = window.api?.ownership?.windowKey ?? 'main'
      const windowKind = window.api?.ownership?.windowKind ?? 'main'
      if (!store) {
        return null
      }
      const drawnWorkspaceSet = new Set<string>()
      const addDrawn = (map: Record<string, readonly unknown[] | undefined> | undefined): void => {
        for (const [wsId, items] of Object.entries(map ?? {})) {
          if (Array.isArray(items) && items.length > 0) {
            drawnWorkspaceSet.add(wsId)
          }
        }
      }
      addDrawn(store.tabsByWorktree)
      addDrawn(store.browserTabsByWorktree)
      addDrawn(store.unifiedTabsByWorktree)
      const browserTabIds = Object.values(store.browserTabsByWorktree ?? {})
        .flatMap((tabs) => tabs ?? [])
        .map((tab) => tab.id)
      const emulatorTabIds = Object.values(store.unifiedTabsByWorktree ?? {})
        .flatMap((tabs) => tabs ?? [])
        .filter((tab) => tab.contentType === 'simulator')
        .map((tab) => tab.id)
      const mountedWebviewTabIds = [
        ...document.querySelectorAll<HTMLElement>('[data-browser-overlay-tab-id]')
      ]
        .filter((slot) =>
          Boolean(slot.dataset.browserOverlayTabId && slot.querySelector('webview'))
        )
        .map((slot) => slot.dataset.browserOverlayTabId!)
      const managers = window.__paneManagers ? [...window.__paneManagers.entries()] : []
      const mountedTabIds = managers.map(([tabId]) => tabId)
      const mountedPtyIds = new Set<string>([
        ...managers.flatMap(([, manager]) =>
          manager
            .getPanes()
            .map((pane) => pane.container?.dataset?.ptyId)
            .filter((id): id is string => Boolean(id))
        ),
        ...[...document.querySelectorAll<HTMLElement>('[data-pty-id]')]
          .map((node) => node.dataset.ptyId)
          .filter((id): id is string => Boolean(id))
      ])
      return {
        windowKey,
        windowKind,
        activeWorktreeId: store.activeWorktreeId ?? null,
        drawnWorkspaces: [...drawnWorkspaceSet],
        mountedTabIds,
        mountedPtyIds: [...mountedPtyIds],
        openFileIds: store.openFiles.map((file) => file.id),
        browserTabIds,
        mountedWebviewTabIds,
        emulatorTabIds
      }
    })
    .catch(() => null)
}

function findOwnershipViolations(
  snapshots: readonly WindowRenderSnapshot[],
  ownership: OwnershipSnapshot
): string[] {
  const violations: string[] = []
  const seenActive = new Map<string, string>()
  const seenDrawn = new Map<string, string>()
  const seenTabs = new Map<string, string>()
  const seenPtys = new Map<string, string>()
  const seenFiles = new Map<string, string>()
  const seenBrowserTabs = new Map<string, string>()
  const seenWebviews = new Map<string, string>()
  const seenEmulatorTabs = new Map<string, string>()

  const checkUnique = (
    map: Map<string, string>,
    id: string,
    windowKey: string,
    label: string
  ): void => {
    const existing = map.get(id)
    if (existing && existing !== windowKey) {
      violations.push(`${label} "${id}" shown in both "${existing}" and "${windowKey}"`)
      return
    }
    map.set(id, windowKey)
  }

  for (const snap of snapshots) {
    if (snap.activeWorktreeId) {
      checkUnique(seenActive, snap.activeWorktreeId, snap.windowKey, 'activeWorktreeId')
      const expectedOwner =
        ownership.ownerByWorkspace[
          workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, snap.activeWorktreeId)
        ] ?? 'main'
      if (expectedOwner !== snap.windowKey) {
        violations.push(
          `activeWorktreeId "${snap.activeWorktreeId}" active in "${snap.windowKey}" but owned by "${expectedOwner}"`
        )
      }
    }
    for (const wsId of snap.drawnWorkspaces) {
      checkUnique(seenDrawn, wsId, snap.windowKey, 'workspace layout')
      const expectedOwner =
        ownership.ownerByWorkspace[workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, wsId)] ?? 'main'
      if (expectedOwner !== snap.windowKey) {
        violations.push(
          `workspace layout "${wsId}" drawn in "${snap.windowKey}" but owned by "${expectedOwner}"`
        )
      }
    }
    for (const tabId of snap.mountedTabIds) {
      checkUnique(seenTabs, tabId, snap.windowKey, 'mounted tab')
    }
    for (const ptyId of snap.mountedPtyIds) {
      checkUnique(seenPtys, ptyId, snap.windowKey, 'mounted PTY')
    }
    for (const fileId of snap.openFileIds) {
      checkUnique(seenFiles, fileId, snap.windowKey, 'open editor file')
    }
    for (const browserTabId of snap.browserTabIds) {
      checkUnique(seenBrowserTabs, browserTabId, snap.windowKey, 'browser tab')
    }
    for (const webviewTabId of snap.mountedWebviewTabIds) {
      checkUnique(seenWebviews, webviewTabId, snap.windowKey, 'mounted browser webview')
    }
    for (const emulatorTabId of snap.emulatorTabIds) {
      checkUnique(seenEmulatorTabs, emulatorTabId, snap.windowKey, 'emulator tab')
    }
  }
  return violations
}

/** Assert every open window draws only what it owns and nothing is duplicated across windows. */
export async function assertNothingShownTwice(
  app: ElectronApplication,
  expectedWindowCount: number,
  stepLabel: string
): Promise<OwnershipSnapshot> {
  let latestOwnership: OwnershipSnapshot = { claims: [], ownerByWorkspace: {} }
  await expect
    .poll(
      async () => {
        // Playwright includes <webview> guest WebContents in app.windows(); inspect only Orca app windows.
        const openPages = app.windows().filter((page) => !page.isClosed())
        const isAppWindow = await Promise.all(
          openPages.map((page) =>
            page.evaluate(() => Boolean(window.api?.ownership)).catch(() => false)
          )
        )
        const livePages = openPages.filter((_, index) => isAppWindow[index])
        if (livePages.length !== expectedWindowCount) {
          return [`expected ${expectedWindowCount} open windows, found ${livePages.length}`]
        }
        const rawSnaps = await Promise.all(livePages.map((page) => readWindowRenderSnapshot(page)))
        const snaps = rawSnaps.filter((snap): snap is WindowRenderSnapshot => snap !== null)
        if (snaps.length !== rawSnaps.length) {
          return ['window store not ready yet']
        }
        const ownership: OwnershipSnapshot = await livePages[0]!.evaluate(
          () => window.api.ownership?.get() ?? { claims: [], ownerByWorkspace: {} }
        )
        latestOwnership = ownership
        return findOwnershipViolations(snaps, ownership)
      },
      {
        timeout: 20_000,
        message: `Exclusive ownership invariant failed at step "${stepLabel}"`
      }
    )
    .toEqual([])
  return latestOwnership
}

/** Quit via app.quit() so Electron runs before-quit and freezes/flushes window-list.json for restore. */
export async function quitAppPreservingWindowList(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ app: electronApp }) => {
    setImmediate(() => {
      electronApp.quit()
    })
  })
}
