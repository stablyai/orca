// Lifecycle coverage for empty split groups:
// Source Control & chat choosers, Cmd+W/Cmd+T/drag/split-again/move-source,
// window reload, app relaunch + disk check + released-build downgrade read, and workspace sleep/wake & delete.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Page } from '@stablyai/playwright-test'
import { TEST_REPO_PATH_FILE } from './global-setup'
import { closeElectronAppForE2E } from './helpers/electron-process-shutdown'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'
import { expect, test } from './helpers/orca-app'
import { attachRepoAndOpenTerminal, createRestartSession } from './helpers/orca-restart'
import {
  launchPackagedDesktopOnProfile,
  packagedExecutable,
  packagedExecutableMissing,
  PACKAGED_EXECUTABLE_ENV
} from './helpers/packaged-old-orca'
import { createDesktopMobilePairingOffer } from './helpers/paired-electron-client'
import { pairMobileClient } from './helpers/paired-mobile-client'
import { readPersistedProfileState } from './helpers/persisted-profile-state'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { waitForActiveTerminalManager } from './helpers/terminal'
import type { RuntimeMobileSessionTabsResult } from '../../src/shared/remote-runtime/session-graph/runtime-session-contracts'
import type { TabGroupLayoutNode } from '../../src/shared/workspace-layout/tab-groups/tab-types'

type WindowGroups = { groups: { id: string; tabs: number }[]; active: string | null }

function windowGroups(page: Page, worktreeId: string): Promise<WindowGroups> {
  return page.evaluate((id) => {
    const state = window.__store!.getState()
    return {
      groups: (state.groupsByWorktree[id] ?? []).map((group) => ({
        id: group.id,
        tabs: group.tabOrder.length
      })),
      active: state.activeGroupIdByWorktree[id] ?? null
    }
  }, worktreeId)
}

function collectLeafGroupIds(
  node: TabGroupLayoutNode | undefined,
  out = new Set<string>()
): Set<string> {
  if (!node) {
    return out
  }
  if (node.type === 'leaf') {
    out.add(node.groupId)
    return out
  }
  collectLeafGroupIds(node.first, out)
  collectLeafGroupIds(node.second, out)
  return out
}

async function splitEmptyChooser(
  page: Page,
  worktreeId: string,
  source: string,
  opts: { landing?: boolean } = { landing: true }
): Promise<string> {
  const groupId = await page.evaluate(
    ([id, from, landing]) =>
      window.__store!.getState().createEmptySplitGroup(id, from!, 'right', { landing }) ?? '',
    [worktreeId, source, opts.landing === true] as const
  )
  expect(groupId).not.toBe('')
  return groupId
}

/** Toggle pin on the source group's first tab so main publishes a layout frame. */
async function triggerMainFrame(page: Page, worktreeId: string, source: string, pin: boolean) {
  await page.evaluate(
    ([id, group, nextPin]) => {
      const state = window.__store!.getState()
      const tabId = state.groupsByWorktree[id]!.find((entry) => entry.id === group)!.tabOrder[0]!
      if (nextPin) {
        state.pinTab(tabId, { recordInteraction: false })
      } else {
        state.unpinTab(tabId)
      }
    },
    [worktreeId, source, pin] as const
  )
  await page.waitForTimeout(1_500)
}

test('Source Control split and chat chooser: Cmd+W, Cmd+T, drag tab in, and move source group', async ({
  orcaPage,
  testRepoPath
}) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'layout-owner path only')
  test.setTimeout(180_000)
  await waitForSessionReady(orcaPage)
  const worktreeId = await waitForActiveWorktree(orcaPage)
  await waitForActiveTerminalManager(orcaPage, 30_000)
  const worktree = `id:${worktreeId}`
  const phone = pairMobileClient(await createDesktopMobilePairingOffer(orcaPage))
  const list = () => phone.call<RuntimeMobileSessionTabsResult>('session.tabs.list', { worktree })
  let pinned = false
  const frameFromMain = async (source: string) => {
    pinned = !pinned
    await triggerMainFrame(orcaPage, worktreeId, source, pinned)
  }

  try {
    const initial = await windowGroups(orcaPage, worktreeId)
    const source = initial.groups[0]!.id

    // 1. Source Control modifier-click split path: createEmptySplitGroup (non-landing) + openDiff.
    const readmePath = path.join(testRepoPath, 'README.md')
    const scGroup = await orcaPage.evaluate(
      ([id, from, filePath]) => {
        const state = window.__store!.getState()
        const targetGroupId = state.createEmptySplitGroup(id, from, 'right') ?? ''
        state.openDiff(id, filePath, 'README.md', 'markdown', false, {
          targetGroupId,
          preview: false
        })
        return targetGroupId
      },
      [worktreeId, source, readmePath] as const
    )
    expect(scGroup).not.toBe('')
    await expect
      .poll(
        async () =>
          (await windowGroups(orcaPage, worktreeId)).groups.find((g) => g.id === scGroup)?.tabs ??
          -1,
        { timeout: 30_000 }
      )
      .toBe(1)
    await frameFromMain(source)
    expect((await windowGroups(orcaPage, worktreeId)).groups.map((g) => g.id)).toContain(scGroup)

    // Close the diff tab so only the source group remains.
    await orcaPage.evaluate(
      ([id, group]) => {
        const state = window.__store!.getState()
        const tabId = state.groupsByWorktree[id]!.find((g) => g.id === group)!.tabOrder[0]!
        state.closeUnifiedTab(tabId)
      },
      [worktreeId, scGroup] as const
    )
    await expect
      .poll(async () => (await windowGroups(orcaPage, worktreeId)).groups.map((g) => g.id), {
        timeout: 30_000
      })
      .toEqual([source])

    // 2. Chat split chooser: Cmd+W closes it; Cmd+T opens into it.
    const chooserForClose = await splitEmptyChooser(orcaPage, worktreeId, source)
    await frameFromMain(source)
    expect((await windowGroups(orcaPage, worktreeId)).active).toBe(chooserForClose)
    expect((await list()).tabGroups?.map((g) => g.id)).toEqual([source])

    await orcaPage.keyboard.press('ControlOrMeta+w')
    await expect
      .poll(async () => (await windowGroups(orcaPage, worktreeId)).groups.map((g) => g.id), {
        timeout: 30_000
      })
      .toEqual([source])

    const chooserForTerminal = await splitEmptyChooser(orcaPage, worktreeId, source)
    await orcaPage.keyboard.press('ControlOrMeta+t')
    await expect
      .poll(
        async () =>
          (await windowGroups(orcaPage, worktreeId)).groups.find((g) => g.id === chooserForTerminal)
            ?.tabs ?? -1,
        { timeout: 30_000 }
      )
      .toBe(1)
    await expect
      .poll(async () => (await list()).tabGroups?.map((g) => g.id), { timeout: 30_000 })
      .toEqual([source, chooserForTerminal])

    // 3. Drag a tab into an empty chooser (close the extra split first so both tabs stay visible in the strip).
    await orcaPage.evaluate(
      ([id, group]) => {
        const state = window.__store!.getState()
        const tabId = state.groupsByWorktree[id]!.find((g) => g.id === group)!.tabOrder[0]!
        const tab = state.unifiedTabsByWorktree[id]!.find((t) => t.id === tabId)!
        state.closeTab(tab.entityId)
      },
      [worktreeId, chooserForTerminal] as const
    )
    await expect
      .poll(async () => (await windowGroups(orcaPage, worktreeId)).groups.map((g) => g.id), {
        timeout: 30_000
      })
      .toEqual([source])

    await orcaPage.evaluate(
      ([id, group, filePath]) => {
        window.__store!.getState().openFile(
          {
            filePath,
            relativePath: 'README.md',
            worktreeId: id,
            language: 'markdown',
            mode: 'edit'
          },
          { targetGroupId: group }
        )
      },
      [worktreeId, source, readmePath] as const
    )
    await expect
      .poll(
        async () =>
          (await windowGroups(orcaPage, worktreeId)).groups.find((g) => g.id === source)?.tabs ?? 0,
        { timeout: 30_000 }
      )
      .toBeGreaterThanOrEqual(2)

    const dropTarget = await splitEmptyChooser(orcaPage, worktreeId, source)
    await frameFromMain(source)
    const draggedTabId = await orcaPage.evaluate(
      ([id, from]) => {
        const state = window.__store!.getState()
        const order = state.groupsByWorktree[id]!.find((g) => g.id === from)!.tabOrder
        return order.at(-1)!
      },
      [worktreeId, source] as const
    )
    const fromTab = orcaPage.locator(`[data-tab-id="${draggedTabId}"]`).first()
    const targetPane = orcaPage.locator(`[data-tab-group-body-id="${dropTarget}"]`).first()
    await fromTab.scrollIntoViewIfNeeded()
    await expect(fromTab).toBeVisible({ timeout: 15_000 })
    await expect(targetPane).toBeVisible({ timeout: 15_000 })
    const fromBox = (await fromTab.boundingBox())!
    const toBox = (await targetPane.boundingBox())!
    await orcaPage.mouse.move(fromBox.x + fromBox.width / 2, fromBox.y + fromBox.height / 2)
    await orcaPage.mouse.down()
    // Cross dnd-kit's pointer activation threshold first so the pane-body droppable enables.
    await orcaPage.mouse.move(fromBox.x + fromBox.width / 2 + 12, fromBox.y + fromBox.height / 2, {
      steps: 4
    })
    await orcaPage.waitForTimeout(200)
    await orcaPage.mouse.move(toBox.x + toBox.width / 2, toBox.y + toBox.height / 2, {
      steps: 12
    })
    await orcaPage.waitForTimeout(200)
    await orcaPage.mouse.up()
    await expect
      .poll(
        async () =>
          (await windowGroups(orcaPage, worktreeId)).groups.find((g) => g.id === dropTarget)
            ?.tabs ?? 0,
        { timeout: 30_000 }
      )
      .toBe(1)
    await frameFromMain(source)
    expect(
      (await windowGroups(orcaPage, worktreeId)).groups.find((g) => g.id === dropTarget)?.tabs
    ).toBe(1)

    // 4. Move the source group beside `dropTarget` by dragging its sole tab onto `dropTarget`'s bottom edge while a chooser is held beside it.
    const heldBesideSource = await splitEmptyChooser(orcaPage, worktreeId, source)
    const sourceTabId = await orcaPage.evaluate(
      ([id, from]) =>
        window.__store!.getState().groupsByWorktree[id]!.find((g) => g.id === from)!.tabOrder[0]!,
      [worktreeId, source] as const
    )
    const sourceTabEl = orcaPage.locator(`[data-tab-id="${sourceTabId}"]`).first()
    const dropTargetBody = orcaPage.locator(`[data-tab-group-body-id="${dropTarget}"]`).first()
    await sourceTabEl.scrollIntoViewIfNeeded()
    const sourceBox = (await sourceTabEl.boundingBox())!
    const otherBox = (await dropTargetBody.boundingBox())!
    await orcaPage.mouse.move(sourceBox.x + sourceBox.width / 2, sourceBox.y + sourceBox.height / 2)
    await orcaPage.mouse.down()
    await orcaPage.mouse.move(
      sourceBox.x + sourceBox.width / 2 + 12,
      sourceBox.y + sourceBox.height / 2,
      { steps: 4 }
    )
    await orcaPage.waitForTimeout(200)
    await orcaPage.mouse.move(
      otherBox.x + otherBox.width / 2,
      otherBox.y + otherBox.height * 0.85,
      {
        steps: 12
      }
    )
    await orcaPage.waitForTimeout(200)
    await orcaPage.mouse.up()
    await frameFromMain(source)
    expect((await windowGroups(orcaPage, worktreeId)).groups.map((g) => g.id)).toContain(
      heldBesideSource
    )
  } finally {
    phone.dispose()
  }
})

test('splitting a chooser again and closing the source tab keeps both choosers', async ({
  orcaPage
}) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'layout-owner path only')
  await waitForSessionReady(orcaPage)
  const worktreeId = await waitForActiveWorktree(orcaPage)
  await waitForActiveTerminalManager(orcaPage, 30_000)

  const source = (await windowGroups(orcaPage, worktreeId)).groups[0]!.id
  const first = await splitEmptyChooser(orcaPage, worktreeId, source)
  const second = await splitEmptyChooser(orcaPage, worktreeId, first)
  await expect
    .poll(async () => (await windowGroups(orcaPage, worktreeId)).groups.map((g) => g.id), {
      timeout: 30_000
    })
    .toEqual([source, first, second])

  // Close the source group's sole tab: both choosers must remain in main's layout and on screen.
  await orcaPage.evaluate(
    ([id, group]) => {
      const state = window.__store!.getState()
      const tabId = state.groupsByWorktree[id]!.find((g) => g.id === group)!.tabOrder[0]!
      const tab = state.unifiedTabsByWorktree[id]!.find((t) => t.id === tabId)!
      state.closeTab(tab.entityId)
    },
    [worktreeId, source] as const
  )
  await orcaPage.waitForTimeout(2_000)
  expect((await windowGroups(orcaPage, worktreeId)).groups.map((g) => g.id)).toEqual([
    first,
    second
  ])
})

test('a chooser outlives a window reload (main holds it), and a reloaded window opens a file into a lone chooser', async (// oxlint-disable-next-line no-empty-pattern -- owns its restart session
{}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'layout-owner path only')
  const repoPath = readFileSync(TEST_REPO_PATH_FILE, 'utf8').trim()
  test.skip(!repoPath || !existsSync(repoPath), 'no seeded repo')
  test.setTimeout(240_000)

  const session = createRestartSession(testInfo)
  let app: Awaited<ReturnType<typeof session.launch>>['app'] | undefined
  try {
    const launched = await session.launch()
    app = launched.app
    const page = launched.page
    const worktreeId = await attachRepoAndOpenTerminal(page, repoPath)
    await waitForSessionReady(page)
    await waitForActiveTerminalManager(page, 30_000)
    const source = (await windowGroups(page, worktreeId)).groups[0]!.id

    // Window reload with a chooser beside source: main still holds it, so the reloaded window draws it.
    const chooser = await splitEmptyChooser(page, worktreeId, source)
    await expect
      .poll(async () => (await windowGroups(page, worktreeId)).groups.map((g) => g.id), {
        timeout: 30_000
      })
      .toEqual([source, chooser])
    await page.reload()
    await page.waitForFunction(() => Boolean(window.__store), null, { timeout: 30_000 })
    await waitForSessionReady(page)
    await expect
      .poll(async () => (await windowGroups(page, worktreeId)).groups.map((g) => g.id), {
        timeout: 30_000
      })
      .toEqual([source, chooser])
    await page.evaluate(([id, group]) => window.__store!.getState().closeEmptyGroup(id, group), [
      worktreeId,
      chooser
    ] as const)
    await expect
      .poll(async () => (await windowGroups(page, worktreeId)).groups.map((g) => g.id), {
        timeout: 30_000
      })
      .toEqual([source])

    // Reload with a lone chooser held in main: the reloaded window must still be able to open a file.
    const lone = await splitEmptyChooser(page, worktreeId, source)
    await page.evaluate(
      ([id, group]) => {
        const state = window.__store!.getState()
        const tabId = state.groupsByWorktree[id]!.find((g) => g.id === group)!.tabOrder[0]!
        const tab = state.unifiedTabsByWorktree[id]!.find((t) => t.id === tabId)!
        state.closeTab(tab.entityId)
      },
      [worktreeId, source] as const
    )
    await expect
      .poll(async () => (await windowGroups(page, worktreeId)).groups.map((g) => g.id), {
        timeout: 30_000
      })
      .toEqual([lone])

    await page.reload()
    await page.waitForFunction(() => Boolean(window.__store), null, { timeout: 30_000 })
    await waitForSessionReady(page)
    // The reloaded window lists the workspace only once its catalog loads: activate it after that.
    await expect
      .poll(
        () =>
          page.evaluate((id) => {
            const state = window.__store!.getState()
            if (state.activeWorktreeId !== id) {
              state.setActiveWorktree(id)
            }
            return window.__store!.getState().activeWorktreeId === id
          }, worktreeId),
        { timeout: 30_000 }
      )
      .toBe(true)
    await page.evaluate(
      ([id, filePath]) => {
        const state = window.__store!.getState()
        state.openFile({
          filePath,
          relativePath: 'README.md',
          worktreeId: id,
          language: 'markdown',
          mode: 'edit'
        })
      },
      [worktreeId, path.join(repoPath, 'README.md')] as const
    )
    // Wait for main's reply and frame so an optimistic draw refused by main cannot false-pass.
    await page.waitForTimeout(2_000)
    await expect
      .poll(
        () =>
          page.evaluate(
            (id) =>
              (window.__store!.getState().unifiedTabsByWorktree[id] ?? []).some(
                (tab) => tab.contentType === 'editor'
              ),
            worktreeId
          ),
        {
          timeout: 15_000,
          message: 'A reloaded window could not open a file while a lone chooser was held'
        }
      )
      .toBe(true)
  } finally {
    await session.dispose(app)
  }
})

test('app relaunch drops choosers, disk profile stays clean, and released-build downgrade reads it cleanly', async (// oxlint-disable-next-line no-empty-pattern -- owns its launches
{}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'layout-owner path only')
  test.skip(packagedExecutableMissing, `${PACKAGED_EXECUTABLE_ENV} must point at a released Orca`)
  const repoPath = readFileSync(TEST_REPO_PATH_FILE, 'utf8').trim()
  test.skip(!repoPath || !existsSync(repoPath), 'no seeded repo')
  test.setTimeout(360_000)

  const session = createRestartSession(testInfo)
  let app: Awaited<ReturnType<typeof session.launch>>['app'] | undefined
  try {
    const first = await session.launch()
    app = first.app
    const worktreeId = await attachRepoAndOpenTerminal(first.page, repoPath)
    await waitForSessionReady(first.page)
    await waitForActiveTerminalManager(first.page, 30_000)
    const source = (await windowGroups(first.page, worktreeId)).groups[0]!.id
    const chooser = await splitEmptyChooser(first.page, worktreeId, source)
    await expect
      .poll(async () => (await windowGroups(first.page, worktreeId)).groups.map((g) => g.id), {
        timeout: 30_000
      })
      .toEqual([source, chooser])

    await session.close(app)
    app = undefined

    // Saved profile on disk must contain no empty groups, no landing marks, and no dangling tree leaves.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: read back from this test's own profile.
    const saved = readPersistedProfileState(session.userDataDir) as {
      workspaceSession?: {
        tabGroups?: Record<string, { id: string; tabOrder: string[] }[]>
        tabGroupLayouts?: Record<string, TabGroupLayoutNode>
      }
    }
    expect(JSON.stringify(saved)).not.toContain(chooser)
    const savedGroups = Object.values(saved.workspaceSession?.tabGroups ?? {}).flat()
    expect(savedGroups.length).toBeGreaterThan(0)
    expect(savedGroups.filter((group) => group.tabOrder.length === 0)).toEqual([])
    const savedGroupIds = new Set(savedGroups.map((group) => group.id))
    for (const tree of Object.values(saved.workspaceSession?.tabGroupLayouts ?? {})) {
      for (const leafGroupId of collectLeafGroupIds(tree)) {
        expect(savedGroupIds.has(leafGroupId)).toBe(true)
      }
    }

    // Downgrade read (released build) opens the profile cleanly with zero empty groups.
    const downgrade = await launchPackagedDesktopOnProfile(
      packagedExecutable!,
      session.userDataDir,
      testInfo
    )
    app = downgrade.app
    // Read the DOM directly because a packaged release exposes no window.__store.
    await expect
      .poll(
        () =>
          downgrade.page.evaluate((wtId) => {
            const groupIds = [
              ...document.querySelectorAll<HTMLElement>(
                `[data-tab-group-body-id][data-worktree-id="${wtId}"]`
              )
            ]
              .map((el) => el.dataset.tabGroupBodyId ?? '')
              .filter(Boolean)
            const tabCount = new Set(
              [...document.querySelectorAll<HTMLElement>('[data-tab-id]')]
                .map((el) => el.dataset.tabId ?? '')
                .filter(Boolean)
            ).size
            return { groupIds, tabCount }
          }, worktreeId),
        { timeout: 60_000, message: 'Released build never rendered the single surviving group' }
      )
      .toEqual({ groupIds: [source], tabCount: 1 })
    await closeElectronAppForE2E(app)
    app = undefined

    // Current-build relaunch after downgrade still restores cleanly with no chooser.
    const backOn = await session.launch()
    app = backOn.app
    await waitForSessionReady(backOn.page)
    await waitForActiveWorktree(backOn.page)
    await expect
      .poll(async () => (await windowGroups(backOn.page, worktreeId)).groups, { timeout: 30_000 })
      .toEqual([{ id: source, tabs: 1 }])
  } finally {
    await session.dispose(app)
  }
})

test('workspace sleep/wake and workspace delete with a chooser held', async (// oxlint-disable-next-line no-empty-pattern -- owns its session
{}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'layout-owner path only')
  test.setTimeout(240_000)

  const folderDir = mkdtempSync(path.join(os.tmpdir(), 'orca-empty-group-folder-'))
  writeFileSync(path.join(folderDir, 'notes.txt'), 'hello\n')
  const session = createRestartSession(testInfo)
  let app: Awaited<ReturnType<typeof session.launch>>['app'] | undefined
  try {
    const launched = await session.launch()
    app = launched.app
    const page = launched.page
    await waitForSessionReady(page)

    const folderId = await page.evaluate(async (dir) => {
      const added = await window.api.repos.add({ path: dir, kind: 'folder' })
      if ('error' in added) {
        throw new Error(added.error)
      }
      const store = window.__store!
      await store.getState().fetchRepos({ runtimeEnvironmentId: null, throwOnError: true })
      await store.getState().fetchWorktrees(added.repo.id)
      const wt = store.getState().worktreesByRepo[added.repo.id]?.[0]
      if (!wt) {
        throw new Error('folder workspace did not surface')
      }
      store.getState().setActiveWorktree(wt.id)
      return { repoId: added.repo.id, worktreeId: wt.id }
    }, folderDir)
    await waitForActiveTerminalManager(page, 30_000)

    const source = (await windowGroups(page, folderId.worktreeId)).groups[0]!.id
    const chooser = await splitEmptyChooser(page, folderId.worktreeId, source)
    await expect
      .poll(async () => (await windowGroups(page, folderId.worktreeId)).groups.map((g) => g.id), {
        timeout: 30_000
      })
      .toEqual([source, chooser])

    // Sleep workspace via main's sleep IPC while chooser is held.
    const outcomes = await page.evaluate(
      (wt) =>
        window.api.worktrees.sleep({
          targets: [
            { worktreeId: wt, terminalHost: { kind: 'self' }, chatHosts: [{ kind: 'self' }] }
          ],
          markChatsAsleep: true
        }),
      folderId.worktreeId
    )
    expect(outcomes[0]?.failure).toBeUndefined()

    // Wake by re-selecting the workspace: terminal wakes cleanly and no empty group was saved.
    await page.evaluate((wt) => {
      window.__store!.getState().setActiveWorktree(wt)
    }, folderId.worktreeId)
    await waitForActiveTerminalManager(page, 30_000)
    expect((await windowGroups(page, folderId.worktreeId)).groups.map((g) => g.id)).toContain(
      source
    )

    // Delete the folder workspace while a chooser is held.
    const removed = await page.evaluate(async (repoId) => {
      await window.__store!.getState().removeProject(repoId, { hostId: 'local' })
      return window.__store!.getState().repos.some((r) => r.id === repoId)
    }, folderId.repoId)
    expect(removed).toBe(false)
  } finally {
    await session.dispose(app)
    rmSync(folderDir, { recursive: true, force: true })
  }
})
