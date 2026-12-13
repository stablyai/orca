// A diff opened on a host with no window lands in main's layout instead of failing renderer_unavailable;
// phones list and close it, and a paired desktop draws, reuses and closes the same tab.
import { HOST_TERMINAL_SURFACE_SEPARATOR } from '../../src/shared/workspace-layout/terminal-surface-id'
import type { RuntimeMobileSessionTabsResult } from '../../src/shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeWorktreePsSummary } from '../../src/shared/worktree/catalog/runtime-worktree-contracts'
import { expect, test } from './helpers/orca-app'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'
import { pairMobileClient } from './helpers/paired-mobile-client'
import { readServerLayout } from './helpers/paired-desktop-server-layout'
import {
  launchPairedElectronClient,
  type PairedElectronClient
} from './helpers/paired-electron-client'

test.skip(!LAYOUT_OWNER_SWITCH_ON, 'layout-owner path only')

test('a phone opens, reuses and closes a diff on a windowless host', async ({ testRepoPath }) => {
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
    const list = () => phone.call<RuntimeMobileSessionTabsResult>('session.tabs.list', { worktree })
    const rows = async () =>
      (await list()).tabs.flatMap((tab) =>
        tab.type === 'file' || tab.type === 'markdown'
          ? [
              {
                id: tab.id,
                mode: tab.mode,
                relativePath: tab.relativePath,
                ...(tab.type === 'file' && tab.diffSource ? { diffSource: tab.diffSource } : {}),
                ...(tab.type === 'file' && tab.oldPath ? { oldPath: tab.oldPath } : {})
              }
            ]
          : []
      )
    const diffs = async () => (await rows()).filter((row) => row.mode === 'diff')

    const opened = await phone.call<{ opened: boolean }>('files.openDiff', {
      worktree,
      relativePath: 'README.md',
      staged: true,
      oldPath: 'OLD.md'
    })
    expect(opened.opened).toBe(true)
    await expect
      .poll(async () => (await diffs()).map(({ id: _id, ...row }) => row), { timeout: 30_000 })
      .toEqual([
        { mode: 'diff', relativePath: 'README.md', diffSource: 'staged', oldPath: 'OLD.md' }
      ])

    // Closing the workspace's only tab (the diff) empties its rows.
    const [sole] = await diffs()
    await phone.call('session.tabs.close', { worktree, tabId: sole!.id, reason: 'user' })
    await expect.poll(rows, { timeout: 30_000 }).toEqual([])
    await phone.call('files.openDiff', {
      worktree,
      relativePath: 'README.md',
      staged: true,
      oldPath: 'OLD.md'
    })
    await expect.poll(async () => (await diffs()).length, { timeout: 30_000 }).toBe(1)

    // The same diff again reuses its tab; an unstaged one is a second tab, and its arrival shows both opens settled.
    await phone.call('files.openDiff', { worktree, relativePath: 'README.md', staged: true })
    await phone.call('files.openDiff', { worktree, relativePath: 'README.md', staged: false })
    await expect
      .poll(async () => (await diffs()).map((row) => row.diffSource).sort(), { timeout: 30_000 })
      .toEqual(['staged', 'unstaged'])

    // An edit tab of the same file stays when its diffs close.
    await phone.call('files.open', { worktree, relativePath: 'README.md' })
    await expect
      .poll(async () => (await rows()).filter((row) => row.mode === 'edit').length, {
        timeout: 30_000
      })
      .toBe(1)
    for (const diff of await diffs()) {
      await phone.call('session.tabs.close', { worktree, tabId: diff.id, reason: 'user' })
    }
    await expect
      .poll(async () => (await rows()).map((row) => row.mode), { timeout: 30_000 })
      .toEqual(['edit'])
  } finally {
    await host.dispose()
  }
})

test('a paired desktop draws, reuses and closes a diff the server opened', async ({
  testRepoPath
}, testInfo) => {
  test.setTimeout(300_000)
  const host = await launchHeadlessPairedRuntimeHost()
  let client: PairedElectronClient | null = null
  try {
    const added = await host.client.call<{ repo: { id: string } }>('repo.add', {
      path: testRepoPath,
      kind: 'folder'
    })
    let worktreeId = ''
    await expect
      .poll(
        async () => {
          const listed = await host.client.call<{ worktrees: { id: string }[] }>('worktree.list', {
            repo: `id:${added.result.repo.id}`
          })
          worktreeId = listed.result.worktrees[0]?.id ?? ''
          return worktreeId
        },
        { timeout: 30_000 }
      )
      .not.toBe('')
    const created = await host.client.call<{ tab: { id: string } }>('session.tabs.createTerminal', {
      worktree: `id:${worktreeId}`,
      activate: false,
      select: false,
      navigation: 'caller'
    })
    expect(created.result.tab.id.split(HOST_TERMINAL_SURFACE_SEPARATOR)[0]).toBeTruthy()
    const serverDiffTabs = async () =>
      ((await readServerLayout(host, worktreeId))?.tabs ?? []).filter((tab) => tab.kind === 'diff')

    client = await launchPairedElectronClient(host.offer, testInfo, 'server-diff-open')
    const desktop = client
    await expect
      .poll(
        () =>
          desktop.page.evaluate(
            ({ environmentId, worktreeId }) => {
              const state = window.__store?.getState()
              if (!state?.allWorktrees().some((worktree) => worktree.id === worktreeId)) {
                return false
              }
              if (state.activeWorktreeId !== worktreeId) {
                state.setActiveView('terminal')
                state.setActiveWorktree(worktreeId, `runtime:${environmentId}`)
              }
              return window.__isFrameDrawnServerWorkspaceE2E?.(environmentId, worktreeId) === true
            },
            { environmentId: desktop.environmentId, worktreeId }
          ),
        { timeout: 90_000, message: 'The desktop never drew the server workspace from frames' }
      )
      .toBe(true)

    await host.client.call('files.openDiff', {
      worktree: `id:${worktreeId}`,
      relativePath: 'README.md',
      staged: false
    })
    const desktopDiffs = () =>
      desktop.page.evaluate(
        ({ worktreeId }) => {
          const state = window.__store!.getState()
          const tabs = (state.unifiedTabsByWorktree[worktreeId] ?? []).filter(
            (tab) => tab.contentType === 'diff'
          )
          return tabs.map((tab) => {
            const file = state.openFiles.find((entry) => entry.id === tab.entityId)
            return {
              fileId: tab.entityId,
              mode: file?.mode ?? null,
              owner: file?.runtimeEnvironmentId ?? null
            }
          })
        },
        { worktreeId }
      )
    let fileId = ''
    await expect
      .poll(
        async () => {
          const drawn = await desktopDiffs()
          fileId = drawn[0]?.fileId ?? ''
          return drawn.map(({ fileId: _id, ...rest }) => rest)
        },
        { timeout: 30_000, message: 'The desktop never drew the server-opened diff' }
      )
      .toEqual([{ mode: 'diff', owner: desktop.environmentId }])

    // The desktop's own open of the same diff reuses the server's tab.
    const filePath = await desktop.page.evaluate(
      ({ worktreeId, fileId }) =>
        window
          .__store!.getState()
          .openFiles.find((entry) => entry.id === fileId && entry.worktreeId === worktreeId)
          ?.filePath ?? '',
      { worktreeId, fileId }
    )
    await desktop.page.evaluate(
      ({ worktreeId, filePath }) =>
        window.__store!.getState().openDiff(worktreeId, filePath, 'README.md', 'markdown', false),
      { worktreeId, filePath }
    )
    await desktop.page.waitForTimeout(1_500)
    expect(await serverDiffTabs()).toHaveLength(1)
    expect(await desktopDiffs()).toHaveLength(1)

    // Closing it on the desktop closes the server's tab.
    await desktop.page.evaluate((id) => window.__store!.getState().closeFile(id), fileId)
    await expect.poll(serverDiffTabs, { timeout: 30_000 }).toHaveLength(0)
  } finally {
    await client?.dispose()
    await host.dispose()
  }
})
