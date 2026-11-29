/**
 * Two switch-on desktops, A and B, paired to one switch-on `orca serve`. An empty split group A makes
 * (a chat split's chooser) is A's alone, as it was when only A's window held it: the server's frames
 * draw it for A and never for B, and B sees the group once A's first tab lands in it.
 *
 * Run (switch-on: ORCA_LAYOUT_OWNER=main ORCA_SERVER_LAYOUT_OWNER=main in the env):
 *   pnpm exec playwright test tests/layout-owner-e2e/paired-two-desktops-empty-chooser.spec.ts \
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
import { readServerLayout } from './helpers/paired-desktop-server-layout'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'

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

  test('shows only on the desktop that made it, and on both once its first tab lands', async ({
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

      const landing = await a.page.evaluate(
        ([wt, from]) =>
          window.__store!.getState().createEmptySplitGroup(wt, from!, 'right', { landing: true }) ??
          '',
        [worktreeId, source!.id]
      )
      expect(landing).not.toBe('')
      // The server's frames keep it for A only: B and any other client never see it.
      await nextFrame(host, worktreeId, 't1')
      await a.page.waitForTimeout(2_000)
      expect((await groupsOf(a.page, worktreeId)).map((group) => group.id)).toContain(landing)
      expect((await groupsOf(b.page, worktreeId)).map((group) => group.id)).not.toContain(landing)
      expect(
        ((await readServerLayout(host, worktreeId))?.groups ?? []).map((group) => group.id)
      ).not.toContain(landing)

      // A's first tab in it: a file opened into A's focused empty group, as its chooser does.
      await a.page.evaluate(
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
          group: landing,
          filePath: path.join(testRepoPath, 'README.md'),
          environmentId: a.environmentId
        }
      )
      await expect
        .poll(
          async () => (await groupsOf(a.page, worktreeId)).find((group) => group.id === landing),
          { timeout: 30_000 }
        )
        .toEqual({ id: landing, tabs: 1 })
      await expect
        .poll(
          async () => (await groupsOf(b.page, worktreeId)).find((group) => group.id === landing),
          { timeout: 30_000, message: 'B never drew the group once its first tab landed' }
        )
        .toEqual({ id: landing, tabs: 1 })
    } finally {
      for (const client of clients) {
        await client.dispose()
      }
      await host.dispose()
    }
  })
})
