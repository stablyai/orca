// A phone's diff open on a host with no window lands in main's layout instead of failing renderer_unavailable.
import { expect, test } from './helpers/orca-app'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'
import { pairMobileClient } from './helpers/paired-mobile-client'
import type { RuntimeMobileSessionTabsResult } from '../../src/shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeWorktreePsSummary } from '../../src/shared/worktree/catalog/runtime-worktree-contracts'

test('a phone opens a staged diff on a windowless host and sees its tab', async ({
  testRepoPath
}) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'layout-owner path only')
  test.setTimeout(180_000)
  const host = await launchHeadlessPairedRuntimeHost({ pairingScope: 'mobile' })
  const phone = pairMobileClient(host.offer)
  try {
    await host.client.call('repo.add', { path: testRepoPath, kind: 'git' })
    let worktreeId = ''
    await expect
      .poll(
        async () => {
          const { worktrees } = await phone.call<{ worktrees: RuntimeWorktreePsSummary[] }>(
            'worktree.ps',
            { limit: 1_000 }
          )
          worktreeId = worktrees.find((row) => row.path === testRepoPath)?.worktreeId ?? ''
          return worktreeId
        },
        { timeout: 30_000 }
      )
      .not.toBe('')
    const worktree = `id:${worktreeId}`
    const opened = await phone.call<{ opened: boolean }>('files.openDiff', {
      worktree,
      relativePath: 'README.md',
      staged: true,
      oldPath: 'OLD.md'
    })
    expect(opened.opened).toBe(true)
    const diffTabs = async () => {
      const result = await phone.call<RuntimeMobileSessionTabsResult>('session.tabs.list', {
        worktree
      })
      return result.tabs.flatMap((tab) =>
        tab.type === 'file' && tab.mode === 'diff'
          ? [{ relativePath: tab.relativePath, diffSource: tab.diffSource, oldPath: tab.oldPath }]
          : []
      )
    }
    await expect
      .poll(diffTabs, { timeout: 30_000 })
      .toEqual([{ relativePath: 'README.md', diffSource: 'staged', oldPath: 'OLD.md' }])
    // A second open of the same diff reuses its tab.
    await phone.call('files.openDiff', { worktree, relativePath: 'README.md', staged: true })
    expect(await diffTabs()).toHaveLength(1)
  } finally {
    await host.dispose()
  }
})
