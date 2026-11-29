/**
 * Two switch-on desktops paired to a switch-on `orca serve`, plus a paired phone:
 * - Only the creator desktop sees its empty chooser; the other desktop and phone never see it until
 *   its first tab lands.
 * - Moving a tab or emptying the chooser's anchor group from the other desktop must never leak the
 *   creator's empty chooser to that desktop.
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
import type { RuntimeMobileSessionTabsResult } from '../../src/shared/remote-runtime/session-graph/runtime-session-contracts'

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

function nextFrame(host: HeadlessPairedRuntimeHost, worktreeId: string, title: string) {
  return host.client.call('terminal.create', { worktree: `id:${worktreeId}`, title })
}

test.describe('paired desktops and phone with an empty chooser', () => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Needs the layout-owner path (ORCA_LAYOUT_OWNER=main)')

  test('only the creator sees the chooser, phone and second desktop hide it until first tab, and other-desktop split/move never leaks it', async ({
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
      const worktree = `id:${worktreeId}`
      await nextFrame(host, worktreeId, 't0')
      await nextFrame(host, worktreeId, 't1')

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

      // Desktop A creates a chooser; only A sees it, while B and phone (`session.tabs.list`) do not.
      const landing = await a.page.evaluate(
        ([wt, from]) =>
          window.__store!.getState().createEmptySplitGroup(wt, from!, 'right', { landing: true }) ??
          '',
        [worktreeId, source!.id]
      )
      expect(landing).not.toBe('')
      await nextFrame(host, worktreeId, 't2')
      await a.page.waitForTimeout(2_000)

      expect((await groupsOf(a.page, worktreeId)).map((g) => g.id)).toContain(landing)
      expect((await groupsOf(b.page, worktreeId)).map((g) => g.id)).not.toContain(landing)
      const serverPhoneBefore = await host.client.call<RuntimeMobileSessionTabsResult>(
        'session.tabs.list',
        { worktree }
      )
      expect(serverPhoneBefore.result.tabGroups?.map((g) => g.id)).toEqual([source!.id])
      expect(serverPhoneBefore.result.activeGroupId).toBe(source!.id)

      // Desktop B splits one of the source group's tabs into a new group: A's chooser must NOT leak to B!
      const bTabToSplit = await b.page.evaluate(
        ([wt, from]) =>
          window.__store!.getState().groupsByWorktree[wt]!.find((g) => g.id === from)!.tabOrder[0]!,
        [worktreeId, source!.id] as const
      )
      await b.page
        .locator(`[data-testid="sortable-tab"][data-tab-id="${bTabToSplit}"]`)
        .click({ button: 'right', force: true })
      await b.page.getByRole('menuitem', { name: 'Move Tab to Split' }).hover()
      await b.page.getByRole('menuitem', { name: 'Down', exact: true }).click()
      await b.page.waitForTimeout(2_000)

      expect(
        (await groupsOf(b.page, worktreeId)).map((g) => g.id),
        'Desktop B saw Desktop A empty chooser after B split a tab'
      ).not.toContain(landing)

      // Desktop A opens its first tab into the chooser: A, B, and phone all see it.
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
        .poll(async () => (await groupsOf(b.page, worktreeId)).find((g) => g.id === landing), {
          timeout: 30_000
        })
        .toEqual({ id: landing, tabs: 1 })
      await expect
        .poll(
          async () =>
            (
              await host.client.call<RuntimeMobileSessionTabsResult>('session.tabs.list', {
                worktree
              })
            ).result.tabGroups?.map((g) => g.id),
          { timeout: 30_000 }
        )
        .toContain(landing)
    } finally {
      for (const client of clients) {
        await client.dispose()
      }
      await host.dispose()
    }
  })
})
