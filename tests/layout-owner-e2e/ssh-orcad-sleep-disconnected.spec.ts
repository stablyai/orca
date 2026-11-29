// Without host contact, Sleep must keep the workspace open and shell alive until a connected retry confirms stop.
// The default-branch fixture remains listed under Hide sleeping in either outcome.
import type { Page } from '@stablyai/playwright-test'
import { expect, test } from './helpers/orca-app'
import { startFreezableTcpProxy, type FreezableTcpProxy } from './helpers/freezable-tcp-proxy'
import {
  echoMarker,
  launchManagedWorkspace,
  openTerminalTab,
  skipUnlessManagedDockerHost,
  withManagedHost
} from './helpers/orcad-managed-workspace'
import { knownSwitchOnFailure } from './helpers/layout-owner-known-failure'

skipUnlessManagedDockerHost()
test.skip(process.platform === 'win32', 'The Docker SSH host uses POSIX tooling')

const KEPT_OPEN = /kept open/

/** The sidebar's Sleep on the workspace's row, as a user does it. */
async function sleepFromSidebar(page: Page, worktreeId: string): Promise<void> {
  const row = page.locator(`[data-worktree-sidebar] [data-worktree-id="${worktreeId}"]`).first()
  await row.scrollIntoViewIfNeeded()
  await row.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Sleep', exact: true }).click()
}

function livePtys(page: Page, worktreeId: string): Promise<number> {
  return page.evaluate((id) => {
    const state = window.__store!.getState()
    return (state.tabsByWorktree[id] ?? []).reduce(
      (n, tab) => n + (state.ptyIdsByTabId[tab.id]?.length ?? 0),
      0
    )
  }, worktreeId)
}

test('sleep on a disconnected SSH host keeps the workspace open, and sleeping again retries', async (// oxlint-disable-next-line no-empty-pattern -- Owns its app launch through a restart session.
{}, testInfo) => {
  knownSwitchOnFailure('C5-L312')
  test.setTimeout(12 * 60_000)
  const proxies: FreezableTcpProxy[] = []
  try {
    await withManagedHost(testInfo, async (fixture) => {
      const { host } = fixture
      const proxy = await startFreezableTcpProxy(host.input.host, host.input.port ?? 22)
      proxies.push(proxy)
      host.input = { ...host.input, port: proxy.port }
      const { page, seeded } = await launchManagedWorkspace(fixture)
      const tabId = await openTerminalTab(page, seeded.worktreeId)
      await echoMarker(page, tabId, 'BEFORE_SLEEP')
      proxy.cut('silent')
      await sleepFromSidebar(page, seeded.worktreeId)
      await expect(page.getByText(KEPT_OPEN).first()).toBeVisible({ timeout: 90_000 })
      // Unconfirmed, so not counted as exited: the window keeps the terminal bound.
      expect(await livePtys(page, seeded.worktreeId)).toBeGreaterThan(0)
      await page.screenshot({ path: testInfo.outputPath('kept-open.png') })

      proxy.restore()
      // The same shell answers once the network is back: the failed sleep never stopped it.
      await echoMarker(page, tabId, 'AFTER_RESTORE')
      await expect
        .poll(
          async () => {
            // Sleeping again is the retry: the host's own answer resumes the paused queue.
            await sleepFromSidebar(page, seeded.worktreeId)
            await page.waitForTimeout(3_000)
            return livePtys(page, seeded.worktreeId)
          },
          { timeout: 180_000, intervals: [5_000] }
        )
        .toBe(0)
    })
  } finally {
    await Promise.all(proxies.map((proxy) => proxy.close()))
  }
})
