// Match server session-tab handles to the paired desktop’s bound panes.
import { expect } from '../electron-app/orca-app'
import type { HeadlessPairedRuntimeHost } from '../server-hosts/headless-paired-runtime-host'
import type { PairedElectronClient } from './paired-electron-client'

export async function openTab(client: PairedElectronClient, worktreeId: string, webTabId: string) {
  await client.page.evaluate(
    ({ environmentId, worktreeId, webTabId }) => {
      const state = window.__store!.getState()
      state.setActiveView('terminal')
      state.setActiveWorktree(worktreeId, `runtime:${environmentId}`)
      state.setActiveTab(webTabId)
    },
    { environmentId: client.environmentId, worktreeId, webTabId }
  )
  await expect
    .poll(() => client.page.evaluate((id) => window.__paneManagers?.has(id) ?? false, webTabId), {
      timeout: 60_000,
      message: 'The frame-drawn terminal tab never mounted'
    })
    .toBe(true)
}

export async function waitForWorktree(
  host: Pick<HeadlessPairedRuntimeHost, 'client'>,
  repoId: string
): Promise<string> {
  let worktreeId = ''
  await expect
    .poll(
      async () => {
        const listed = await host.client.call<{ worktrees: { id: string }[] }>('worktree.list', {
          repo: `id:${repoId}`
        })
        worktreeId = listed.result.worktrees[0]?.id ?? ''
        return worktreeId
      },
      { timeout: 30_000, message: 'Serve host never listed its folder workspace' }
    )
    .not.toBe('')
  return worktreeId
}
