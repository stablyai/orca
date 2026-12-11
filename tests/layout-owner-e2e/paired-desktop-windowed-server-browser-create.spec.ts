/**
 * A switch-on desktop paired to another switch-on desktop that has its window open (a windowed
 * server) draws that desktop's workspace from its layout frames. A browser tab the paired desktop
 * creates there is written by the server's main before its page answers, under the paired
 * desktop's page id, so the placeholder stays the one tab through later frames on both screens,, and
 * a close from that desktop is gone on both once the server answers.
 *
 * Run (switch-on: ORCA_LAYOUT_OWNER=main in the env):
 *   pnpm exec playwright test tests/layout-owner-e2e/paired-desktop-windowed-server-browser-create.spec.ts \
 *     --config tests/layout-owner-playwright.config.ts --project electron-headless --workers=1
 */
import type { Page } from '@stablyai/playwright-test'
import { expect, test } from './helpers/orca-app'
import {
  launchPairedElectronClient,
  type PairedElectronClient
} from './helpers/paired-electron-client'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'

type DrawnBrowserTab = { id: string; tabBarId: string | null; pages: string[] }

function drawnBrowserTabs(page: Page, worktreeId: string): Promise<DrawnBrowserTab[]> {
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

async function pairToWindowedServer(
  server: Page,
  testInfo: Parameters<typeof launchPairedElectronClient>[1],
  name = 'windowed-server'
) {
  const offer = await server.evaluate(() =>
    window.api.mobile.getRuntimePairingUrl({ address: '127.0.0.1', reach: 'this-computer' })
  )
  if (!offer.available) {
    throw new Error('the windowed server could not mint a pairing offer')
  }
  return launchPairedElectronClient({ pairingUrl: offer.pairingUrl }, testInfo, name)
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
      { timeout: 90_000, message: "The windowed server's workspace never drew from frames" }
    )
    .toBe(true)
}

test.describe('a paired desktop creating a browser tab on a windowed server', () => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Needs the layout-owner path (ORCA_LAYOUT_OWNER=main)')

  test("keeps its placeholder as the server's tab, on both screens, through later frames", async ({
    orcaPage
  }, testInfo) => {
    test.setTimeout(300_000)
    const worktreeId = await orcaPage.evaluate(() => window.__store!.getState().activeWorktreeId)
    expect(worktreeId).not.toBeNull()
    const client = await pairToWindowedServer(orcaPage, testInfo)
    const serverFrame = (wt: string) =>
      orcaPage.evaluate((id) => window.__store!.getState().createTab(id), wt)
    try {
      await serverFrame(worktreeId!)
      await drawFromFrames(client, worktreeId!)
      const { page } = client

      await page.evaluate(async () => {
        const state = window.__store!.getState()
        await state.updateSettings({ browserClientHostedRemoteEnabled: false })
        await state.openNewBrowserTabInActiveWorkspace(
          state.activeGroupIdByWorktree[state.activeWorktreeId!]!
        )
      })
      const [placeholder] = await drawnBrowserTabs(page, worktreeId!)
      // Named by its page, as the server's main names the tab it writes.
      expect(placeholder).toMatchObject({ tabBarId: placeholder!.id, pages: [placeholder!.id] })
      // The server's window draws that tab under the same id.
      await expect
        .poll(async () => (await drawnBrowserTabs(orcaPage, worktreeId!)).map((tab) => tab.id), {
          timeout: 30_000
        })
        .toEqual([placeholder!.id])

      for (let index = 0; index < 3; index += 1) {
        await serverFrame(worktreeId!)
      }
      await page.waitForTimeout(2_000)
      expect(await drawnBrowserTabs(page, worktreeId!)).toEqual([placeholder])
      expect((await drawnBrowserTabs(orcaPage, worktreeId!)).map((tab) => tab.id)).toEqual([
        placeholder!.id
      ])

      // Closed from the paired desktop: the server's answer comes once its main dropped the tab,
      // so no later frame draws it back on either screen.
      await page.evaluate(
        (tabId) => window.__store!.getState().closeBrowserTab(tabId),
        placeholder!.id
      )
      await expect.poll(() => drawnBrowserTabs(page, worktreeId!), { timeout: 30_000 }).toEqual([])
      await expect
        .poll(() => drawnBrowserTabs(orcaPage, worktreeId!), { timeout: 30_000 })
        .toEqual([])
      await serverFrame(worktreeId!)
      await page.waitForTimeout(2_000)
      expect(await drawnBrowserTabs(page, worktreeId!)).toEqual([])
    } finally {
      await client.dispose()
    }
  })
})
