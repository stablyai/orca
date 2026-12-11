// A pin made through the store's pinTab (automatic placements use it, not the tab menu) must reach main: survive its next frame and a relaunch.
import { existsSync, readFileSync } from 'node:fs'
import type { Page } from '@stablyai/playwright-test'
import { test, expect } from './helpers/orca-app'
import { TEST_REPO_PATH_FILE } from './global-setup'
import { attachRepoAndOpenTerminal, createRestartSession } from './helpers/orca-restart'
import { waitForActiveTerminalManager } from './helpers/terminal'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'

const TITLE = 'store-pin-probe'

function pinnedOf(page: Page, worktreeId: string, tabId: string): Promise<boolean | null> {
  return page.evaluate(
    ([id, tab]) =>
      (window.__store!.getState().unifiedTabsByWorktree[id] ?? []).find(
        (entry: { id: string }) => entry.id === tab
      )?.isPinned ?? null,
    [worktreeId, tabId]
  )
}

test('a pin made through the store action survives main’s next frame and a relaunch', async (// oxlint-disable-next-line no-empty-pattern -- owns both launches
{}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Needs the layout-owner path (ORCA_LAYOUT_OWNER=main)')
  const repoPath = readFileSync(TEST_REPO_PATH_FILE, 'utf8').trim()
  test.skip(!repoPath || !existsSync(repoPath), 'no seeded repo')
  const session = createRestartSession(testInfo)
  let app: Awaited<ReturnType<typeof session.launch>>['app'] | undefined
  try {
    const first = await session.launch()
    app = first.app
    const worktreeId = await attachRepoAndOpenTerminal(first.page, repoPath)
    await waitForSessionReady(first.page)
    await waitForActiveWorktree(first.page)
    await waitForActiveTerminalManager(first.page, 30_000)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: read from the app under test; the pin lookups below fail on an unknown id.
    const tabId = await first.page.evaluate(() => window.__store!.getState().activeTabId as string)
    await first.page.evaluate(
      (id) => window.__store!.getState().pinTab(id, { recordInteraction: false }),
      tabId
    )
    // A later change makes main publish a frame for this tab; it must still show the pin.
    await first.page.evaluate(
      ([id, title]) => window.__store!.getState().setTabCustomTitle(id, title),
      [tabId, TITLE]
    )
    await expect
      .poll(
        () =>
          first.page.evaluate(
            ([id, tab]) =>
              (window.__store!.getState().unifiedTabsByWorktree[id] ?? []).find(
                (entry: { id: string }) => entry.id === tab
              )?.customLabel ?? null,
            [worktreeId, tabId]
          ),
        { timeout: 30_000 }
      )
      .toBe(TITLE)
    await expect
      .poll(() => pinnedOf(first.page, worktreeId, tabId), {
        timeout: 10_000,
        message: 'Main’s frame dropped the pin'
      })
      .toBe(true)
    await session.close(app)
    app = undefined

    const again = await session.launch()
    app = again.app
    await waitForSessionReady(again.page)
    await expect
      .poll(() => pinnedOf(again.page, worktreeId, tabId), {
        timeout: 30_000,
        message: 'The pin did not survive a relaunch'
      })
      .toBe(true)
  } finally {
    await session.dispose(app)
  }
})
