// An empty split group (Source Control, chat split landing) is main's too: main's frames keep it and its
// focus, Cmd+W closes it (not the source's tab), and Cmd+T opens into it, beside its source. It lives in
// main's memory only, so a relaunch drops it as the window-owned path does.
import { existsSync, readFileSync } from 'node:fs'
import type { Page } from '@stablyai/playwright-test'
import { TEST_REPO_PATH_FILE } from './global-setup'
import { readPersistedProfileState } from './helpers/persisted-profile-state'
import { attachRepoAndOpenTerminal, createRestartSession } from './helpers/orca-restart'
import { waitForActiveTerminalManager } from './helpers/terminal'
import { expect, test } from './helpers/orca-app'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'
import { createDesktopMobilePairingOffer } from './helpers/paired-electron-client'
import { pairMobileClient } from './helpers/paired-mobile-client'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import type { RuntimeMobileSessionTabsResult } from '../../src/shared/remote-runtime/session-graph/runtime-session-contracts'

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

async function splitEmptyGroup(page: Page, worktreeId: string, source: string): Promise<string> {
  const groupId = await page.evaluate(
    ([id, from]) =>
      window.__store!.getState().createEmptySplitGroup(id, from!, 'right', { landing: true }) ?? '',
    [worktreeId, source]
  )
  expect(groupId).not.toBe('')
  return groupId
}

test('an empty split group keeps focus through main frames, and Cmd+W / Cmd+T act on it', async ({
  orcaPage
}) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'layout-owner path only')
  await waitForSessionReady(orcaPage)
  const worktreeId = await waitForActiveWorktree(orcaPage)
  const worktree = `id:${worktreeId}`
  const phone = pairMobileClient(await createDesktopMobilePairingOffer(orcaPage))
  const list = () => phone.call<RuntimeMobileSessionTabsResult>('session.tabs.list', { worktree })
  // A pin toggle on the source's first tab is a layout write that places no tab: main publishes a frame.
  let pinned = false
  const frameFromMain = async (source: string) => {
    pinned = !pinned
    await orcaPage.evaluate(
      ([id, group, pin]) => {
        const state = window.__store!.getState()
        const tabId = state.groupsByWorktree[id]!.find((entry) => entry.id === group)!.tabOrder[0]!
        if (pin) {
          state.pinTab(tabId, { recordInteraction: false })
        } else {
          state.unpinTab(tabId)
        }
      },
      [worktreeId, source, pinned] as const
    )
    await orcaPage.waitForTimeout(1_500)
  }
  try {
    await phone.call('files.open', { worktree, relativePath: 'README.md' })
    let source = ''
    await expect
      .poll(
        async () => {
          source = (await list()).tabGroups?.[0]?.id ?? ''
          const drawn = await windowGroups(orcaPage, worktreeId)
          return source !== '' && drawn.groups.some((group) => group.id === source)
        },
        { timeout: 30_000 }
      )
      .toBe(true)
    const sourceTabs = (await windowGroups(orcaPage, worktreeId)).groups.find(
      (group) => group.id === source
    )!.tabs

    const landing = await splitEmptyGroup(orcaPage, worktreeId, source)
    await frameFromMain(source)
    expect(await windowGroups(orcaPage, worktreeId)).toEqual({
      groups: [
        { id: source, tabs: sourceTabs },
        { id: landing, tabs: 0 }
      ],
      active: landing
    })
    // Clients that predate empty groups never see one, nor have it named active.
    const listed = await list()
    expect(listed.tabGroups?.map((group) => group.id)).toEqual([source])
    expect(listed.activeGroupId).toBe(source)

    // Cmd+W on the focused empty pane closes the pane, never the source group's tab.
    await orcaPage.keyboard.press('ControlOrMeta+w')
    await expect
      .poll(() => windowGroups(orcaPage, worktreeId), { timeout: 30_000 })
      .toEqual({ groups: [{ id: source, tabs: sourceTabs }], active: source })
    await frameFromMain(source)
    expect((await windowGroups(orcaPage, worktreeId)).groups.map((group) => group.id)).toEqual([
      source
    ])

    // Cmd+T in a focused empty pane opens the terminal there, and main places that group beside its source.
    const target = await splitEmptyGroup(orcaPage, worktreeId, source)
    await orcaPage.keyboard.press('ControlOrMeta+t')
    await expect
      .poll(
        async () =>
          (await windowGroups(orcaPage, worktreeId)).groups.find((group) => group.id === target)
            ?.tabs ?? -1,
        { timeout: 30_000 }
      )
      .toBe(1)
    await expect
      .poll(
        async () => {
          const rows = await list()
          const layout = rows.tabGroupLayout
          return {
            groups: rows.tabGroups?.map((group) => group.id),
            right:
              layout?.type === 'split' && layout.second.type === 'leaf'
                ? layout.second.groupId
                : null
          }
        },
        { timeout: 30_000 }
      )
      .toEqual({ groups: [source, target], right: target })
  } finally {
    phone.dispose()
  }
})

test('an empty split group outlives a stream reopen and its source closing, but not a relaunch', async (// oxlint-disable-next-line no-empty-pattern -- owns both launches
{}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'layout-owner path only')
  const repoPath = readFileSync(TEST_REPO_PATH_FILE, 'utf8').trim()
  test.skip(!repoPath || !existsSync(repoPath), 'no seeded repo')
  test.setTimeout(240_000)
  const session = createRestartSession(testInfo)
  let app: Awaited<ReturnType<typeof session.launch>>['app'] | undefined
  try {
    const first = await session.launch()
    app = first.app
    const page = first.page
    const worktreeId = await attachRepoAndOpenTerminal(page, repoPath)
    await waitForSessionReady(page)
    await waitForActiveTerminalManager(page, 30_000)
    const source = (await windowGroups(page, worktreeId)).groups[0]!.id
    const landing = await splitEmptyGroup(page, worktreeId, source)
    await expect
      .poll(() => windowGroups(page, worktreeId), { timeout: 30_000 })
      .toEqual({
        groups: [
          { id: source, tabs: 1 },
          { id: landing, tabs: 0 }
        ],
        active: landing
      })

    // A reopened stream draws the workspace by a full build: the empty group and its focus stay.
    await expect
      .poll(() => page.evaluate(() => typeof window.__endLocalLayoutStreamE2E), { timeout: 15_000 })
      .toBe('function')
    const reopened = await page.evaluate(async () => {
      const end = window.__endLocalLayoutStreamE2E!
      await end()
      const startedAt = Date.now()
      while (window.__endLocalLayoutStreamE2E === end && Date.now() - startedAt < 15_000) {
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      return window.__endLocalLayoutStreamE2E !== end
    })
    expect(reopened, 'the layout stream never reopened').toBe(true)
    await page.waitForTimeout(1_500)
    expect(await windowGroups(page, worktreeId)).toEqual({
      groups: [
        { id: source, tabs: 1 },
        { id: landing, tabs: 0 }
      ],
      active: landing
    })

    // A relaunch drops it, as the window-owned path does; the profile never held it.
    await session.close(app)
    app = undefined
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: read back from the profile this test owns.
    const saved = readPersistedProfileState(session.userDataDir) as {
      workspaceSession?: { tabGroups?: Record<string, { tabOrder: string[] }[]> }
    }
    const savedGroups = Object.values(saved.workspaceSession?.tabGroups ?? {}).flat()
    expect(savedGroups.length).toBeGreaterThan(0)
    expect(savedGroups.filter((group) => group.tabOrder.length === 0)).toEqual([])
    const again = await session.launch()
    app = again.app
    await waitForSessionReady(again.page)
    await waitForActiveWorktree(again.page)
    await expect
      .poll(async () => (await windowGroups(again.page, worktreeId)).groups, { timeout: 30_000 })
      .toEqual([{ id: source, tabs: 1 }])

    // With its source's last tab closed, the empty group stays as the workspace's only pane.
    const lone = await splitEmptyGroup(again.page, worktreeId, source)
    await again.page.evaluate(
      ([id, group]) => {
        const state = window.__store!.getState()
        const tabId = state.groupsByWorktree[id]!.find((entry) => entry.id === group)!.tabOrder[0]!
        const tab = state.unifiedTabsByWorktree[id]!.find((entry) => entry.id === tabId)!
        state.closeTab(tab.entityId)
      },
      [worktreeId, source] as const
    )
    await expect
      .poll(() => windowGroups(again.page, worktreeId), { timeout: 30_000 })
      .toEqual({ groups: [{ id: lone, tabs: 0 }], active: lone })
    await again.page.waitForTimeout(1_500)
    expect(await windowGroups(again.page, worktreeId)).toEqual({
      groups: [{ id: lone, tabs: 0 }],
      active: lone
    })
    expect(await again.page.evaluate(() => window.__store!.getState().activeWorktreeId)).toBe(
      worktreeId
    )
    await again.page.keyboard.press('ControlOrMeta+t')
    await expect
      .poll(async () => (await windowGroups(again.page, worktreeId)).groups, { timeout: 30_000 })
      .toEqual([{ id: lone, tabs: 1 }])
  } finally {
    await session.dispose(app)
  }
})
