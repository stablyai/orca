/**
 * A switch-on desktop paired to a switch-on `orca serve` draws the server's workspace from its
 * layout frames. A browser tab the desktop creates there is written by the server's main before
 * its page starts, under this desktop's page id, so:
 * - the placeholder stays the same tab (same ids, same place) through later frames;
 * - a placeholder closed before the create answers leaves no tab on either side;
 * - a page added to that tab joins it on the server instead of drawing a second tab, and closing
 *   that page leaves the tab with its first page (L292).
 *
 * Run (switch-on: ORCA_LAYOUT_OWNER=main ORCA_SERVER_LAYOUT_OWNER=main in the env):
 *   pnpm exec playwright test tests/layout-owner-e2e/frame-drawn-server-browser-create.spec.ts \
 *     --config tests/layout-owner-playwright.config.ts --project electron-headless --workers=1
 */
import { createServer, type Server } from 'node:http'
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

type DrawnBrowserTab = { id: string; tabBarId: string | null; pages: { id: string }[] }

function drawnBrowserTabs(page: Page, worktreeId: string): Promise<DrawnBrowserTab[]> {
  return page.evaluate((wt) => {
    const state = window.__store!.getState()
    return (state.browserTabsByWorktree[wt] ?? []).map((tab) => ({
      id: tab.id,
      tabBarId:
        (state.unifiedTabsByWorktree[wt] ?? []).find(
          (entry) => entry.contentType === 'browser' && entry.entityId === tab.id
        )?.id ?? null,
      pages: (state.browserPagesByWorkspace[tab.id] ?? []).map((entry) => ({ id: entry.id }))
    }))
  }, worktreeId)
}

/** The tab-bar order of the workspace's only group. */
function drawnTabOrder(page: Page, worktreeId: string): Promise<string[]> {
  return page.evaluate(
    (wt) => window.__store!.getState().groupsByWorktree[wt]?.[0]?.tabOrder ?? [],
    worktreeId
  )
}

async function serverPageIds(host: HeadlessPairedRuntimeHost, worktreeId: string) {
  const listed = await host.client.call<{ tabs: { browserPageId: string }[] }>('browser.tabList', {
    worktree: `id:${worktreeId}`
  })
  return listed.result.tabs.map((tab) => tab.browserPageId).sort()
}

async function startPageServer(): Promise<{ server: Server; origin: string }> {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end('<html><head><title>page</title></head><body>page</body></html>')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('the page server has no port')
  }
  return { server, origin: `http://127.0.0.1:${address.port}` }
}

/** Opens the server workspace on the desktop and waits until frames draw it. */
async function openFrameDrawnWorkspace(
  host: HeadlessPairedRuntimeHost,
  client: PairedElectronClient,
  testRepoPath: string
): Promise<string> {
  const added = await host.client.call<{ repo: { id: string } }>('repo.add', {
    path: testRepoPath,
    kind: 'folder'
  })
  const worktreeId = await waitForWorktree(host, added.result.repo.id)
  await host.client.call('terminal.create', { worktree: `id:${worktreeId}`, title: 't0' })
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
  return worktreeId
}

async function openServerBrowserTab(page: Page, url: string): Promise<void> {
  await page.evaluate(async (target) => {
    const state = window.__store!.getState()
    await state.updateSettings({ browserClientHostedRemoteEnabled: false })
    state.setBrowserDefaultUrl(target)
    await state.openNewBrowserTabInActiveWorkspace(
      state.activeGroupIdByWorktree[state.activeWorktreeId!]!
    )
  }, url)
}

test.describe('frame-drawn server browser create', () => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Needs the layout-owner path (ORCA_LAYOUT_OWNER=main)')

  for (const diagRun of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]) {
    test(`the placeholder is the server tab through later frames; an added page joins it ${diagRun}`, async ({
      testRepoPath
    }, testInfo) => {
      test.setTimeout(300_000)
      const { server, origin } = await startPageServer()
      const host = await launchHeadlessPairedRuntimeHost()
      const client = await launchPairedElectronClient(host.offer, testInfo, 'browser-create')
      const frame = (title: string) =>
        host.client.call('terminal.create', { worktree: `path:${testRepoPath}`, title })
      try {
        const worktreeId = await openFrameDrawnWorkspace(host, client, testRepoPath)
        const { page } = client
        // Pause after the server answered, so the placeholder read is the one drawn before any frame took it.
        await creationFault(page, 'arm')
        const creating = openServerBrowserTab(page, `${origin}/a`)
        await expect
          .poll(() => creationFault(page, 'createdPageId'), { timeout: 30_000 })
          .not.toBeNull()
        const [placeholder] = await drawnBrowserTabs(page, worktreeId)
        expect(placeholder).toBeDefined()
        // Named by its page, as the server names the tab it writes.
        expect(placeholder!.tabBarId).toBe(placeholder!.id)
        expect(placeholder!.pages).toEqual([{ id: placeholder!.id }])
        expect(await creationFault(page, 'release')).toBe(true)
        await creating
        await creationFault(page, 'reset')
        // The settled tab is the placeholder itself: same record, tab-bar entry and page.
        expect(await drawnBrowserTabs(page, worktreeId)).toEqual([placeholder])
        await expect
          .poll(() => serverPageIds(host, worktreeId), { timeout: 30_000 })
          .toEqual([placeholder!.id])
        const orderAfterCreate = await drawnTabOrder(page, worktreeId)
        for (const title of ['t1', 't2', 't3']) {
          await frame(title)
        }
        await expect
          .poll(async () => (await drawnTabOrder(page, worktreeId)).length, { timeout: 30_000 })
          .toBe(orderAfterCreate.length + 3)
        expect(await drawnBrowserTabs(page, worktreeId)).toEqual([placeholder])
        // The browser tab keeps the place it was drawn in; the terminals come after it.
        expect((await drawnTabOrder(page, worktreeId)).slice(0, orderAfterCreate.length)).toEqual(
          orderAfterCreate
        )

        const addedPageId = await page.evaluate(
          ({ tabId, url }) => window.__store!.getState().createBrowserPage(tabId, url)?.id ?? null,
          { tabId: placeholder!.id, url: `${origin}/b` }
        )
        expect(addedPageId).not.toBeNull()
        await expect
          .poll(() => serverPageIds(host, worktreeId), { timeout: 30_000 })
          .toEqual([placeholder!.id, addedPageId!].sort())
        await frame('t4')
        await page.waitForTimeout(2_000)
        expect(await drawnBrowserTabs(page, worktreeId)).toEqual([
          { ...placeholder, pages: [{ id: placeholder!.id }, { id: addedPageId }] }
        ])

        await page.evaluate(
          (pageId) => window.__store!.getState().closeBrowserPage(pageId),
          addedPageId!
        )
        await expect
          .poll(() => serverPageIds(host, worktreeId), { timeout: 30_000 })
          .toEqual([placeholder!.id])
        await frame('t5')
        await page.waitForTimeout(2_000)
        expect(await drawnBrowserTabs(page, worktreeId)).toEqual([placeholder])
      } finally {
        await client.dispose()
        await host.dispose()
        server.close()
      }
    })
  }

  test('a placeholder closed before its create answers leaves no tab on either side', async ({
    testRepoPath
  }, testInfo) => {
    test.setTimeout(300_000)
    const { server, origin } = await startPageServer()
    const host = await launchHeadlessPairedRuntimeHost()
    const client = await launchPairedElectronClient(host.offer, testInfo, 'browser-create-close')
    try {
      const worktreeId = await openFrameDrawnWorkspace(host, client, testRepoPath)
      const { page } = client
      await creationFault(page, 'arm')
      // Settles only once the fault is released; a cancelled create rejects.
      const creating = openServerBrowserTab(page, `${origin}/a`).then(
        () => 'created',
        () => 'not created'
      )
      // Paused after the server wrote the tab and started its page, before the desktop settles.
      await expect
        .poll(() => creationFault(page, 'createdPageId'), { timeout: 30_000 })
        .not.toBeNull()
      const [placeholder] = await drawnBrowserTabs(page, worktreeId)
      expect(await serverPageIds(host, worktreeId)).toEqual([placeholder!.id])
      // Frames that list the tab keep drawing the placeholder, not a second tab.
      await host.client.call('terminal.create', { worktree: `id:${worktreeId}`, title: 't1' })
      await page.waitForTimeout(2_000)
      expect(await drawnBrowserTabs(page, worktreeId)).toEqual([placeholder])

      await page.evaluate(
        (tabId) => window.__store!.getState().closeBrowserTab(tabId),
        placeholder!.id
      )
      expect(await creationFault(page, 'release')).toBe(true)
      expect(await creating).toBe('not created')
      await expect.poll(() => serverPageIds(host, worktreeId), { timeout: 30_000 }).toEqual([])
      await host.client.call('terminal.create', { worktree: `id:${worktreeId}`, title: 't2' })
      await page.waitForTimeout(2_000)
      expect(await drawnBrowserTabs(page, worktreeId)).toEqual([])
    } finally {
      await resetCreationFault(client)
      await client.dispose()
      await host.dispose()
      server.close()
    }
  })
})

/** The renderer's e2e pause after a browser create's reply (`web-runtime-browser-creation-e2e-fault`). */
function creationFault(
  page: Page,
  action: 'arm' | 'release' | 'reset' | 'createdPageId'
): Promise<unknown> {
  return page.evaluate((name) => {
    const fault = window.__webRuntimeBrowserCreationFault
    if (!fault) {
      throw new Error('the browser creation fault hook is not exposed')
    }
    if (name === 'createdPageId') {
      return fault.snapshot().createdPageId
    }
    return fault[name]()
  }, action)
}

async function resetCreationFault(client: PairedElectronClient): Promise<void> {
  await creationFault(client.page, 'reset').catch(() => {})
}
