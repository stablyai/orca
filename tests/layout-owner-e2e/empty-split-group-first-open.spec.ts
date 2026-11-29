// An empty split group (Source Control, chat split landing) lives only in the window until its first tab;
// main's frames must keep it, and that tab's open must make main create the group beside its source.
import { expect, test } from './helpers/orca-app'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'
import { createDesktopMobilePairingOffer } from './helpers/paired-electron-client'
import { pairMobileClient } from './helpers/paired-mobile-client'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import type { RuntimeMobileSessionTabsResult } from '../../src/shared/remote-runtime/session-graph/runtime-session-contracts'

test('an empty split group survives main frames and its first tab lands beside its source', async ({
  orcaPage
}) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'layout-owner path only')
  await waitForSessionReady(orcaPage)
  const worktreeId = await waitForActiveWorktree(orcaPage)
  const worktree = `id:${worktreeId}`
  const windowGroupIds = () =>
    orcaPage.evaluate(
      (id) => (window.__store!.getState().groupsByWorktree[id] ?? []).map((group) => group.id),
      worktreeId
    )
  const phone = pairMobileClient(await createDesktopMobilePairingOffer(orcaPage))
  const list = () => phone.call<RuntimeMobileSessionTabsResult>('session.tabs.list', { worktree })
  try {
    // The source group must be one main holds, so open a tab first.
    await phone.call('files.open', { worktree, relativePath: 'README.md' })
    let sourceGroupId = ''
    await expect
      .poll(
        async () => {
          sourceGroupId = (await list()).tabGroups?.[0]?.id ?? ''
          return sourceGroupId !== '' && (await windowGroupIds()).includes(sourceGroupId)
        },
        { timeout: 30_000 }
      )
      .toBe(true)
    const landingGroupId = await orcaPage.evaluate(
      ([id, source]) =>
        window.__store!.getState().createEmptySplitGroup(id, source, 'right', { landing: true }),
      [worktreeId, sourceGroupId]
    )
    // Another layout write makes main publish a frame for the workspace; the window's empty group stays.
    const before = (await list()).tabs.length
    await phone.call('files.open', { worktree, relativePath: 'package.json' })
    await expect.poll(async () => (await list()).tabs.length, { timeout: 30_000 }).toBe(before + 1)
    await orcaPage.waitForTimeout(1_500)
    expect(await windowGroupIds()).toContain(landingGroupId)
    // Clients that predate empty groups never see one, nor have it named active.
    const listedBefore = await list()
    expect(listedBefore.tabGroups?.map((group) => group.id)).toEqual([sourceGroupId])
    expect(listedBefore.activeGroupId).toBe(sourceGroupId)

    const root = await orcaPage.evaluate(
      (id) =>
        Object.values(window.__store!.getState().worktreesByRepo)
          .flat()
          .find((entry) => entry.id === id)?.path ?? '',
      worktreeId
    )
    await orcaPage.evaluate(
      ([id, filePath, group]) =>
        window.__store!.getState().openDiff(id, filePath, 'README.md', 'markdown', false, {
          targetGroupId: group
        }),
      [worktreeId, `${root}/README.md`, landingGroupId]
    )
    await expect
      .poll(
        async () => {
          const listed = await list()
          const diff = listed.tabs.find((tab) => tab.type === 'file' && tab.mode === 'diff')
          const group = listed.tabGroups?.find((entry) => diff && entry.tabOrder.includes(diff.id))
          const layout = listed.tabGroupLayout
          return {
            groups: listed.tabGroups?.length ?? 0,
            diffAlone: group?.tabOrder.length === 1,
            split:
              layout?.type === 'split'
                ? {
                    direction: layout.direction,
                    diffOnRight:
                      layout.second.type === 'leaf' && layout.second.groupId === group?.id
                  }
                : null
          }
        },
        { timeout: 30_000 }
      )
      .toEqual({
        groups: 2,
        diffAlone: true,
        split: { direction: 'horizontal', diffOnRight: true }
      })
    expect(await windowGroupIds()).toHaveLength(2)

    // An empty group the user closes stays closed through main's next frames.
    const closingGroupId = await orcaPage.evaluate(
      ([id, source]) => window.__store!.getState().createEmptySplitGroup(id, source, 'down'),
      [worktreeId, sourceGroupId]
    )
    await expect.poll(windowGroupIds).toHaveLength(3)
    await orcaPage.evaluate(
      ([id, group]) => window.__store!.getState().closeEmptyGroup(id, group),
      [worktreeId, closingGroupId]
    )
    await phone.call('files.open', { worktree, relativePath: 'README.md' })
    await orcaPage.waitForTimeout(1_500)
    expect(await windowGroupIds()).toHaveLength(2)
    expect(await windowGroupIds()).not.toContain(closingGroupId)
  } finally {
    phone.dispose()
  }
})
