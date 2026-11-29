/**
 * C5-L312 follow-up: a slept server terminal's pane shows as sleeping on the desktop right away. The
 * desktop waits as starting for a bound pane with no handle (typed keys are held for it); a slept pane
 * has none either, so the server must say sleeping or the pane waits out the bounded handle wait.
 * Sleep goes over the local socket: a new WebSocket would mark dead panes sleeping on its own.
 */
import type { Page } from '@stablyai/playwright-test'
import { expect, test } from './helpers/orca-app'
import {
  launchHeadlessPairedRuntimeHost,
  type HeadlessPairedRuntimeHost
} from './helpers/headless-paired-runtime-host'
import { launchPairedElectronClient } from './helpers/paired-electron-client'
import { waitForWorktree } from './helpers/paired-desktop-server-terminal-tab'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'
import { toWebTerminalSurfaceTabId } from '../../src/shared/workspace-layout/terminal-surface-id'

type CreatedTab = { tab: { id: string; leafId: string } }

async function createServerTerminal(
  host: HeadlessPairedRuntimeHost,
  worktreeId: string
): Promise<{ webTabId: string; leafId: string }> {
  const created = await host.client.call<CreatedTab>('session.tabs.createTerminal', {
    worktree: `id:${worktreeId}`,
    activate: false,
    select: false,
    navigation: 'caller'
  })
  const hostTabId = created.result.tab.id.split('::')[0]!
  return { webTabId: toWebTerminalSurfaceTabId(hostTabId), leafId: created.result.tab.leafId }
}

/** Shows the server workspace and tab on the desktop and waits for its pane to mount. */
async function showServerTab(
  page: Page,
  environmentId: string,
  worktreeId: string,
  webTabId: string
): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          (id) =>
            window.__store
              ?.getState()
              .allWorktrees()
              .some((w) => w.id === id) ?? false,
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
  await expect
    .poll(
      () =>
        page.evaluate((id) => {
          const state = window.__store!.getState()
          if (state.unifiedTabsByWorktree[state.activeWorktreeId ?? '']?.some((t) => t.id === id)) {
            state.setActiveTab(id)
          }
          return window.__paneManagers?.has(id) ?? false
        }, webTabId),
      { timeout: 60_000, message: 'the server tab never mounted on the desktop' }
    )
    .toBe(true)
}

function paneStart(page: Page, webTabId: string, leafId: string): Promise<string | null> {
  return page.evaluate(
    (key) => window.__store?.getState().terminalPaneStartsByPaneKey[key]?.status ?? null,
    `${webTabId}:${leafId}`
  )
}

test.describe('a slept server pane', () => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Needs the layout-owner path (ORCA_LAYOUT_OWNER=main)')

  test('shows as sleeping at once', async ({ testRepoPath }, testInfo) => {
    test.setTimeout(300_000)
    const host = await launchHeadlessPairedRuntimeHost()
    const client = await launchPairedElectronClient(host.offer, testInfo, 'slept-pane-status')
    try {
      const added = await host.client.call<{ repo: { id: string } }>('repo.add', {
        path: testRepoPath,
        kind: 'folder'
      })
      const worktreeId = await waitForWorktree(host, added.result.repo.id)
      const { webTabId, leafId } = await createServerTerminal(host, worktreeId)
      await showServerTab(client.page, client.environmentId, worktreeId, webTabId)
      await host.client.call('terminal.sleep', { worktree: `id:${worktreeId}` })
      // Well inside the 5 s handle wait: only the server's own sleeping mark can show this.
      await expect
        .poll(() => paneStart(client.page, webTabId, leafId), { timeout: 3_000, intervals: [100] })
        .toBe('sleeping')
    } finally {
      await client.dispose()
      await host.dispose()
    }
  })
})
