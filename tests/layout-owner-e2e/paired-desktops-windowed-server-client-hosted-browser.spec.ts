/**
 * Two desktops, A and B, paired to a desktop serving with its window open. A creates a browser tab
 * whose page runs in A's own webview (client-hosted). The server's window draws no tab for it, A
 * keeps it through later frames, and B lists the same page as one that runs elsewhere. Runs with
 * the switch off (today's path) and on.
 *
 * Run (switch-on: export ORCA_LAYOUT_OWNER=main ORCA_SERVER_LAYOUT_OWNER=main first):
 *   pnpm exec playwright test tests/layout-owner-e2e/paired-desktops-windowed-server-client-hosted-browser.spec.ts \
 *     --config tests/layout-owner-playwright.config.ts --project electron-headless --workers=1
 */
import type { Page } from '@stablyai/playwright-test'
import { expect, test } from './helpers/orca-app'
import {
  launchPairedElectronClient,
  type PairedElectronClient
} from './helpers/paired-electron-client'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'

type ListedBrowserTab = { id: string; tabBarId: string | null; pages: string[] }

function listedBrowserTabs(page: Page, worktreeId: string): Promise<ListedBrowserTab[]> {
  return page.evaluate((wt) => {
    const state = window.__store!.getState()
    return (state.browserTabsByWorktree[wt] ?? []).map((tab) => ({
      id: tab.id,
      tabBarId:
        (state.unifiedTabsByWorktree[wt] ?? []).find(
          (entry) => entry.contentType === 'browser' && entry.entityId === tab.id
        )?.id ?? null,
      pages: (state.browserPagesByWorkspace[tab.id] ?? []).map((entry) => entry.id)
    }))
  }, worktreeId)
}

async function showServerWorkspace(client: PairedElectronClient, worktreeId: string) {
  await expect
    .poll(
      () =>
        client.page.evaluate(
          ({ environmentId, wt, frameDrawn }) => {
            const state = window.__store!.getState()
            if (state.activeWorktreeId !== wt) {
              state.setActiveView('terminal')
              state.setActiveWorktree(wt, `runtime:${environmentId}`)
            }
            return frameDrawn
              ? window.__isFrameDrawnServerWorkspaceE2E?.(environmentId, wt) === true
              : window.__store!.getState().activeWorktreeId === wt
          },
          {
            environmentId: client.environmentId,
            wt: worktreeId,
            frameDrawn: LAYOUT_OWNER_SWITCH_ON
          }
        ),
      { timeout: 90_000, message: "The windowed server's workspace never showed" }
    )
    .toBe(true)
}

function terminalTabCount(page: Page, worktreeId: string): Promise<number> {
  return page.evaluate(
    (wt) =>
      (window.__store!.getState().unifiedTabsByWorktree[wt] ?? []).filter(
        (entry) => entry.contentType === 'terminal'
      ).length,
    worktreeId
  )
}

const runsElsewhereNotice = (page: Page) => page.getByText('This tab runs on your server')

test.describe('a client-hosted browser tab on a windowed server two desktops share', () => {
  test('runs on the desktop that made it, the server window draws no tab, the other desktop lists it as elsewhere', async ({
    orcaPage
  }, testInfo) => {
    test.setTimeout(360_000)
    const worktreeId = await orcaPage.evaluate(() => window.__store!.getState().activeWorktreeId)
    expect(worktreeId).not.toBeNull()
    const offer = await orcaPage.evaluate(() =>
      window.api.mobile.getRuntimePairingUrl({ address: '127.0.0.1', reach: 'this-computer' })
    )
    if (!offer.available) {
      throw new Error('the windowed server could not mint a pairing offer')
    }
    // Any layout write on the server publishes a frame; wait for the server window to draw it too
    // so main-first createTab cannot leave drewServerTabs sampling a stale server tab count.
    const serverFrame = async () => {
      const before = await terminalTabCount(orcaPage, worktreeId!)
      await orcaPage.evaluate((wt) => window.__store!.getState().createTab(wt), worktreeId!)
      await expect
        .poll(() => terminalTabCount(orcaPage, worktreeId!), { timeout: 30_000 })
        .toBe(before + 1)
    }
    // The terminal tabs those writes made reaching a desktop proves it took the newer frames.
    const drewServerTabs = async (page: Page) => {
      const expected = await terminalTabCount(orcaPage, worktreeId!)
      await expect
        .poll(() => terminalTabCount(page, worktreeId!), { timeout: 30_000 })
        .toBe(expected)
    }
    const clients: PairedElectronClient[] = []
    try {
      await serverFrame()
      const a = await launchPairedElectronClient({ pairingUrl: offer.pairingUrl }, testInfo, 'a')
      clients.push(a)
      await showServerWorkspace(a, worktreeId!)

      // Resolves only once A's own client-page host has started the page.
      await a.page.evaluate(async () => {
        const state = window.__store!.getState()
        await state.updateSettings({ browserClientHostedRemoteEnabled: true })
        await state.openNewBrowserTabInActiveWorkspace(
          state.activeGroupIdByWorktree[state.activeWorktreeId!]!
        )
      })
      const [own] = await listedBrowserTabs(a.page, worktreeId!)
      expect(own?.pages).toHaveLength(1)
      const pageId = own!.pages[0]!

      for (let index = 0; index < 3; index += 1) {
        await serverFrame()
      }
      await drewServerTabs(a.page)
      expect(await listedBrowserTabs(a.page, worktreeId!)).toEqual([own])
      await a.page.evaluate(
        (tabBarId) => window.__store!.getState().activateTab(tabBarId),
        own!.tabBarId!
      )
      // A draws the page in its own pane, not the notice for a page that runs elsewhere.
      await expect(a.page.locator(`[data-browser-page-pane-id="${pageId}"]`)).toBeVisible({
        timeout: 30_000
      })
      await expect(runsElsewhereNotice(a.page)).toHaveCount(0)
      // The server's window never draws a browser tab for a page another desktop runs.
      expect(await listedBrowserTabs(orcaPage, worktreeId!)).toEqual([])

      const b = await launchPairedElectronClient({ pairingUrl: offer.pairingUrl }, testInfo, 'b')
      clients.push(b)
      await showServerWorkspace(b, worktreeId!)
      await expect
        .poll(async () => (await listedBrowserTabs(b.page, worktreeId!)).map((tab) => tab.pages), {
          timeout: 30_000
        })
        .toEqual([[pageId]])
      const [listed] = await listedBrowserTabs(b.page, worktreeId!)
      await b.page.evaluate(
        (tabBarId) => window.__store!.getState().activateTab(tabBarId),
        listed!.tabBarId!
      )
      await expect(runsElsewhereNotice(b.page)).toBeVisible({ timeout: 30_000 })

      await serverFrame()
      await drewServerTabs(a.page)
      await drewServerTabs(b.page)
      expect(await listedBrowserTabs(a.page, worktreeId!)).toEqual([own])
      expect(await listedBrowserTabs(orcaPage, worktreeId!)).toEqual([])
      expect((await listedBrowserTabs(b.page, worktreeId!)).map((tab) => tab.pages)).toEqual([
        [pageId]
      ])
    } finally {
      for (const client of clients) {
        await client.dispose()
      }
    }
  })
})
