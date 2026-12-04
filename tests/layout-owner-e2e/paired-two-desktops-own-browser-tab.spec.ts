/**
 * Two switch-on desktops, A and B, paired to one switch-on `orca serve` that draws the workspace
 * from its layout frames. A browser tab whose page runs in A's own webview is recorded by the
 * server as A's (L315): A keeps drawing it through later frames and through a serve restart (A's
 * reconnect), and B never draws it. A page A adds to it is recorded there too, and A closing it
 * closes it there, so no later frame draws it back. Unpairing A removing the record is a unit test
 * (`client-hosted-browser-tab-records.test.ts`): this headless host has no unpair command.
 *
 * Run (switch-on: ORCA_LAYOUT_OWNER=main ORCA_SERVER_LAYOUT_OWNER=main in the env):
 *   pnpm exec playwright test tests/layout-owner-e2e/paired-two-desktops-own-browser-tab.spec.ts \
 *     --config tests/layout-owner-playwright.config.ts --project electron-headless --workers=1
 */
import type { Page } from '@stablyai/playwright-test'
import { expect, test } from './helpers/orca-app'
import {
  launchHeadlessPairedRuntimeHost,
  type HeadlessPairedRuntimeHost
} from './helpers/headless-paired-runtime-host'
import {
  launchPairedElectronClient,
  type PairedElectronClient
} from './helpers/paired-electron-client'
import { waitForWorktree } from './helpers/paired-desktop-server-terminal-tab'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'

function browserTabIds(page: Page, worktreeId: string): Promise<string[]> {
  return page.evaluate(
    (wt) => (window.__store!.getState().browserTabsByWorktree[wt] ?? []).map((tab) => tab.id),
    worktreeId
  )
}

function browserPageIds(page: Page, browserTabId: string): Promise<string[]> {
  return page.evaluate(
    (id) => (window.__store!.getState().browserPagesByWorkspace[id] ?? []).map((entry) => entry.id),
    browserTabId
  )
}

async function drawFromFrames(client: PairedElectronClient, worktreeId: string): Promise<void> {
  await expect
    .poll(
      () =>
        client.page.evaluate(
          ({ environmentId, wt }) => {
            const state = window.__store!.getState()
            if (state.activeWorktreeId !== wt) {
              state.setActiveView('terminal')
              state.setActiveWorktree(wt, `runtime:${environmentId}`)
            }
            return window.__isFrameDrawnServerWorkspaceE2E?.(environmentId, wt) === true
          },
          { environmentId: client.environmentId, wt: worktreeId }
        ),
      { timeout: 90_000, message: 'The server workspace never drew from frames' }
    )
    .toBe(true)
}

/** Any layout write makes the server publish a frame. */
function nextFrame(host: HeadlessPairedRuntimeHost, worktreeId: string, title: string) {
  return host.client.call('terminal.create', { worktree: `id:${worktreeId}`, title })
}

test.describe('a desktop-only browser tab on a server two desktops share', () => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Needs the layout-owner path (ORCA_LAYOUT_OWNER=main)')

  test('survives frames and a serve restart on its desktop, the other desktop never draws it, and its close and pages reach the server', async ({
    testRepoPath
  }, testInfo) => {
    test.setTimeout(420_000)
    const host = await launchHeadlessPairedRuntimeHost({ pinnedServePort: true })
    const clients: PairedElectronClient[] = []
    try {
      const added = await host.client.call<{ repo: { id: string } }>('repo.add', {
        path: testRepoPath,
        kind: 'folder'
      })
      const worktreeId = await waitForWorktree(host, added.result.repo.id)
      await nextFrame(host, worktreeId, 't0')
      const a = await launchPairedElectronClient(host.offer, testInfo, 'own-tab-a')
      clients.push(a)
      const b = await launchPairedElectronClient(host.offer, testInfo, 'own-tab-b')
      clients.push(b)
      await drawFromFrames(a, worktreeId)
      await drawFromFrames(b, worktreeId)

      // A page in A's own webview, as a relay-era tab or a local document page is.
      const ownTabId = await a.page.evaluate(
        (wt) =>
          window.__store!.getState().createBrowserTab(wt, 'about:blank', {
            browserRuntimeEnvironmentId: null,
            title: 'own'
          }).id,
        worktreeId
      )
      await expect
        .poll(() => browserTabIds(a.page, worktreeId), { timeout: 30_000 })
        .toEqual([ownTabId])
      for (const title of ['t1', 't2', 't3']) {
        await nextFrame(host, worktreeId, title)
      }
      await a.page.waitForTimeout(2_000)
      expect(await browserTabIds(a.page, worktreeId)).toEqual([ownTabId])
      expect(await browserTabIds(b.page, worktreeId)).toEqual([])

      // A reconnects to a restarted server, which drew the workspace from its saved layout.
      await host.restartServeProcess()
      await drawFromFrames(a, worktreeId)
      await drawFromFrames(b, worktreeId)
      await nextFrame(host, worktreeId, 't4')
      await a.page.waitForTimeout(2_000)
      expect(await browserTabIds(a.page, worktreeId)).toEqual([ownTabId])
      expect(await browserTabIds(b.page, worktreeId)).toEqual([])

      // A page added to the tab is the server's to record too, so later frames keep it.
      const addedPageId = await a.page.evaluate(
        (tabId) =>
          window.__store!.getState().createBrowserPage(tabId, 'about:blank', {
            browserRuntimeEnvironmentId: null
          })?.id ?? null,
        ownTabId
      )
      expect(addedPageId).not.toBeNull()
      await nextFrame(host, worktreeId, 't5')
      await a.page.waitForTimeout(2_000)
      expect(await browserPageIds(a.page, ownTabId)).toContain(addedPageId)

      // Closed on A, it is closed on the server: no later frame draws it back.
      await a.page.evaluate((tabId) => window.__store!.getState().closeBrowserTab(tabId), ownTabId)
      await expect.poll(() => browserTabIds(a.page, worktreeId), { timeout: 30_000 }).toEqual([])
      await nextFrame(host, worktreeId, 't6')
      await a.page.waitForTimeout(2_000)
      expect(await browserTabIds(a.page, worktreeId)).toEqual([])
      await host.restartServeProcess()
      await drawFromFrames(a, worktreeId)
      await nextFrame(host, worktreeId, 't7')
      await a.page.waitForTimeout(2_000)
      expect(await browserTabIds(a.page, worktreeId)).toEqual([])
    } finally {
      for (const client of clients) {
        await client.dispose()
      }
      await host.dispose()
    }
  })
})
