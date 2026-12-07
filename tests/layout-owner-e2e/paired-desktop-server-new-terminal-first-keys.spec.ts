/**
 * C5-L312: keys typed into a new server terminal right after its tab opens reach the shell.
 * A switch-on desktop can draw the tab from the server's layout frame before it learns the terminal's
 * handle; the pane must then wait for the server's terminal and hold what was typed. Whether that gap
 * opens here depends on the machine, so this is a plain end-to-end check; the gap itself is pinned by
 * server-layout-frame-ids.test.ts, which fails when the fix is reverted.
 */
import { expect, test } from './helpers/orca-app'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import { launchPairedElectronClient } from './helpers/paired-electron-client'
import { parseRemoteRuntimePtyId } from '../../src/shared/remote-runtime/remote-runtime-pty-id'
import type { RuntimeTerminalRead } from '../../src/shared/terminal/runtime/runtime-terminal-contracts'
import { waitForWorktree } from './helpers/paired-desktop-server-terminal-tab'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'

test('keys typed before a new server terminal binds reach its shell', async ({
  testRepoPath
}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Needs the layout-owner path (ORCA_LAYOUT_OWNER=main)')
  test.setTimeout(300_000)
  const host = await launchHeadlessPairedRuntimeHost()
  const client = await launchPairedElectronClient(host.offer, testInfo, 'new-terminal-first-keys')
  try {
    const added = await host.client.call<{ repo: { id: string } }>('repo.add', {
      path: testRepoPath,
      kind: 'folder'
    })
    const worktreeId = await waitForWorktree(host, added.result.repo.id)
    const { page, environmentId } = client
    const tabIds = (): Promise<string[]> =>
      page.evaluate(
        (id) => (window.__store?.getState().tabsByWorktree[id] ?? []).map((tab) => tab.id),
        worktreeId
      )
    await expect
      .poll(
        () =>
          page.evaluate(
            (id) =>
              window.__store
                ?.getState()
                .allWorktrees()
                .some((worktree) => worktree.id === id) ?? false,
            worktreeId
          ),
        { timeout: 60_000 }
      )
      .toBe(true)
    await page.evaluate(
      ({ worktreeId, environmentId }) => {
        const state = window.__store!.getState()
        state.setActiveView('terminal')
        state.setActiveWorktree(worktreeId, `runtime:${environmentId}`)
      },
      { worktreeId, environmentId }
    )
    // The workspace's first terminal; the new one is created next to it.
    await expect.poll(async () => (await tabIds()).length, { timeout: 60_000 }).toBeGreaterThan(0)
    const before = await tabIds()

    // Type on the first frame the new pane is mounted, bound or not.
    await page.evaluate((known) => {
      const knownIds = new Set(known)
      const typeWhenMounted = (): void => {
        const state = window.__store!.getState()
        const tabs = state.tabsByWorktree[state.activeWorktreeId ?? ''] ?? []
        const fresh = tabs.find((tab) => !knownIds.has(tab.id))
        const pane = fresh ? window.__paneManagers?.get(fresh.id)?.getPanes?.()[0] : undefined
        if (pane) {
          pane.terminal.input("echo FIRST''_KEYS\r", true)
          return
        }
        requestAnimationFrame(typeWhenMounted)
      }
      requestAnimationFrame(typeWhenMounted)
    }, before)
    await page.evaluate(async (worktreeId) => {
      const state = window.__store!.getState()
      await state.openNewTerminalTabInActiveWorkspace(state.activeGroupIdByWorktree[worktreeId]!)
    }, worktreeId)

    let created = ''
    await expect
      .poll(async () => (created = (await tabIds()).find((id) => !before.includes(id)) ?? ''), {
        timeout: 60_000
      })
      .not.toBe('')
    // The server's own screen: a hidden pane may not paint, and the shell is what must get the keys.
    let handle: string | undefined
    await expect
      .poll(
        async () => {
          const ptyId = await page.evaluate(
            (id) => window.__paneManagers?.get(id)?.getPanes?.()[0]?.container.dataset.ptyId ?? '',
            created
          )
          handle = parseRemoteRuntimePtyId(ptyId)?.handle
          return handle ?? null
        },
        { timeout: 30_000, message: 'the new pane never bound its server terminal' }
      )
      .not.toBeNull()
    await expect
      .poll(
        async () =>
          (
            await host.client.call<{ terminal: RuntimeTerminalRead }>('terminal.read', {
              terminal: handle,
              limit: 200
            })
          ).result.terminal.tail.join('\n'),
        { timeout: 30_000 }
      )
      .toContain('FIRST_KEYS')
  } finally {
    await client.dispose()
    await host.dispose()
  }
})
