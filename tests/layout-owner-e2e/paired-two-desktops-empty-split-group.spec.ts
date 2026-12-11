/**
 * Two switch-on desktops, A and B, paired to one switch-on `orca serve`. An empty split group A makes
 * (Source Control, a chat split's chooser) is the server's: B draws it too, and B's divider drag, a
 * file B opens into it and a tab B moves into another work on it as on any group.
 *
 * Run (switch-on: ORCA_LAYOUT_OWNER=main ORCA_SERVER_LAYOUT_OWNER=main in the env):
 *   pnpm exec playwright test tests/layout-owner-e2e/paired-two-desktops-empty-split-group.spec.ts \
 *     --config tests/layout-owner-playwright.config.ts --project electron-headless --workers=1
 */
import path from 'node:path'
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

function rootRatio(page: Page, worktreeId: string): Promise<number | null> {
  return page.evaluate((wt) => {
    const root = window.__store!.getState().layoutByWorktree[wt]
    return root?.type === 'split' ? (root.ratio ?? 0.5) : null
  }, worktreeId)
}

function groupsOf(page: Page, worktreeId: string): Promise<{ id: string; tabs: number }[]> {
  return page.evaluate(
    (wt) =>
      (window.__store!.getState().groupsByWorktree[wt] ?? []).map((group) => ({
        id: group.id,
        tabs: group.tabOrder.length
      })),
    worktreeId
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

test.describe('an empty split group on a server two desktops share', () => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Needs the layout-owner path (ORCA_LAYOUT_OWNER=main)')

  test('shows on both desktops, and the other desktop resizes it, opens into it and moves a tab into one', async ({
    testRepoPath
  }, testInfo) => {
    test.setTimeout(360_000)
    const host = await launchHeadlessPairedRuntimeHost()
    const clients: PairedElectronClient[] = []
    try {
      const added = await host.client.call<{ repo: { id: string } }>('repo.add', {
        path: testRepoPath,
        kind: 'folder'
      })
      const worktreeId = await waitForWorktree(host, added.result.repo.id)
      await nextFrame(host, worktreeId, 't0')
      const a = await launchPairedElectronClient(host.offer, testInfo, 'chooser-a')
      clients.push(a)
      const b = await launchPairedElectronClient(host.offer, testInfo, 'chooser-b')
      clients.push(b)
      await drawFromFrames(a, worktreeId)
      await drawFromFrames(b, worktreeId)
      let source: { id: string } | undefined
      await expect
        .poll(async () => (source = (await groupsOf(a.page, worktreeId))[0]), { timeout: 30_000 })
        .toBeDefined()
      const split = (page: Page) =>
        page.evaluate(
          ([wt, from]) =>
            window
              .__store!.getState()
              .createEmptySplitGroup(wt!, from!, 'right', { landing: true }) ?? '',
          [worktreeId, source!.id]
        )
      const empty = await split(a.page)
      expect(empty).not.toBe('')
      await expect
        .poll(async () => (await groupsOf(b.page, worktreeId)).find((g) => g.id === empty), {
          timeout: 30_000,
          message: "B never drew A's empty group"
        })
        .toEqual({ id: empty, tabs: 0 })

      // B drags the divider beside it: the server keeps B's ratio, and A draws it.
      const grab = b.page.locator('.tab-group-split-grab').first()
      const box = await grab.boundingBox()
      expect(box).not.toBeNull()
      const x = box!.x + box!.width / 2
      const y = box!.y + box!.height / 2
      await b.page.mouse.move(x, y)
      await b.page.mouse.down()
      await b.page.mouse.move(x - 120, y, { steps: 6 })
      await b.page.mouse.up()
      let dragged: number | null = null
      await expect
        .poll(async () => (dragged = await rootRatio(b.page, worktreeId)), { timeout: 30_000 })
        .toBeLessThan(0.49)
      await expect
        .poll(() => rootRatio(a.page, worktreeId), { timeout: 30_000 })
        .toBeCloseTo(dragged!, 3)

      // B opens a file into it: the group's first tab, on both desktops.
      await b.page.evaluate(
        ({ wt, group, filePath, environmentId }) =>
          window.__store!.getState().openFile(
            {
              filePath,
              relativePath: 'README.md',
              worktreeId: wt,
              runtimeEnvironmentId: environmentId,
              language: 'markdown',
              mode: 'edit'
            },
            { targetGroupId: group }
          ),
        {
          wt: worktreeId,
          group: empty,
          filePath: path.join(testRepoPath, 'README.md'),
          environmentId: b.environmentId
        }
      )
      for (const page of [a.page, b.page]) {
        await expect
          .poll(async () => (await groupsOf(page, worktreeId)).find((g) => g.id === empty), {
            timeout: 30_000
          })
          .toEqual({ id: empty, tabs: 1 })
      }

      // A makes another; B moves the file's tab into it, and the group it left closes.
      const second = await split(a.page)
      await expect
        .poll(async () => (await groupsOf(b.page, worktreeId)).some((g) => g.id === second), {
          timeout: 30_000
        })
        .toBe(true)
      // A real drag of the tab onto the empty pane's body, as a user moves it there.
      const tabId = await b.page.evaluate(
        ([wt, from]) =>
          window.__store!.getState().groupsByWorktree[wt!]!.find((g) => g.id === from)!
            .tabOrder[0]!,
        [worktreeId, empty]
      )
      const from = (await b.page
        .locator(`[data-tab-group-strip-id="${empty}"] [data-tab-id="${tabId}"]`)
        .boundingBox())!
      const onto = (await b.page.locator(`[data-tab-group-body-id="${second}"]`).boundingBox())!
      await b.page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
      await b.page.mouse.down()
      await b.page.mouse.move(onto.x + onto.width / 2, onto.y + onto.height / 2, { steps: 10 })
      await b.page.mouse.up()
      for (const page of [a.page, b.page]) {
        await expect
          .poll(
            async () =>
              (await groupsOf(page, worktreeId)).filter((g) => g.id === empty || g.id === second),
            { timeout: 30_000 }
          )
          .toEqual([{ id: second, tabs: 1 }])
      }
    } finally {
      for (const client of clients) {
        await client.dispose()
      }
      await host.dispose()
    }
  })
})
