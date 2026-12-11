/**
 * Switch-on paired desktop + windowless `orca serve` (ORCA_LAYOUT_OWNER=main, ORCA_SERVER_LAYOUT_OWNER=main):
 * 1) Server closes a tab while desktop has it focused, split (one pane and whole tab), or mid-start.
 * 2) Server closes and then recreates a tab with the exact same id (live and across disconnect).
 */
import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@stablyai/playwright-test'
import { toWebTerminalSurfaceTabId } from '../../src/shared/workspace-layout/terminal-surface-id'
import { expect, test } from './helpers/orca-app'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import {
  createHostCliTerminal,
  createRetentionFixtureDirectory,
  writeRetentionFixture
} from './helpers/host-created-terminal-retention-oracle'
import {
  launchPairedElectronClient,
  type PairedElectronClient
} from './helpers/paired-electron-client'
import { expectFrameDrawnTreeMatchesServer } from './helpers/paired-desktop-server-layout'
import {
  expectPanesBoundToHandles,
  openTab,
  readHostHandles,
  waitForWorktree
} from './helpers/paired-desktop-server-terminal-tab'
import { readPairedPaneContent } from './helpers/paired-host-terminal'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'

const scratch = createRetentionFixtureDirectory()
const fixturePath = writeRetentionFixture(scratch)

test.afterAll(() => {
  rmSync(scratch, { recursive: true, force: true })
})

async function waitForDesktopWorktree(page: Page, worktreeId: string): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          (id) =>
            window.__store
              ?.getState()
              .allWorktrees()
              .some((worktree) => worktree.id === id) ?? false,
          worktreeId
        ),
      { timeout: 60_000, message: `Paired desktop never listed workspace ${worktreeId}` }
    )
    .toBe(true)
}

async function readTabState(page: Page, worktreeId: string, webTabId: string) {
  return page.evaluate(
    ({ worktreeId, webTabId }) => {
      const state = window.__store!.getState()
      return {
        tabIds: (state.tabsByWorktree[worktreeId] ?? []).map((t) => t.id),
        activeTabId: state.activeTabId,
        layoutPresent: webTabId in state.terminalLayoutsByTabId,
        ptyIds: state.ptyIdsByTabId[webTabId] ?? null,
        scrollbackPresent: webTabId in state.localOnlyScrollbackByTabId,
        paneManagerPresent: window.__paneManagers?.has(webTabId) ?? false,
        paneStarts: Object.keys(state.terminalPaneStartsByPaneKey).filter((k) =>
          k.startsWith(`${webTabId}:`)
        )
      }
    },
    { worktreeId, webTabId }
  )
}

test.describe('paired desktop handles server tab close and same-id recreate on layout frames', () => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Needs the layout-owner path (ORCA_LAYOUT_OWNER=main)')

  test('server closes a split pane, a focused tab, the last focused tab, and a mid-start tab', async ({
    testRepoPath
  }, testInfo) => {
    test.setTimeout(360_000)
    const host = await launchHeadlessPairedRuntimeHost()
    let client: PairedElectronClient | null = null
    try {
      const added = await host.client.call<{ repo: { id: string } }>('repo.add', {
        path: testRepoPath,
        kind: 'folder'
      })
      const worktreeId = await waitForWorktree(host, added.result.repo.id)

      const first = await createHostCliTerminal(
        async <TResult>(method: string, params: unknown) =>
          (await host.client.call<TResult>(method, params)).result,
        worktreeId,
        fixturePath,
        path.join(scratch, 'close-first.log')
      )
      const splitResult = await host.client.call<{ split: { handle: string; leafId?: string } }>(
        'terminal.split',
        { terminal: first.handle, direction: 'vertical' }
      )
      const secondHandle = splitResult.result.split.handle
      const sibling = await createHostCliTerminal(
        async <TResult>(method: string, params: unknown) =>
          (await host.client.call<TResult>(method, params)).result,
        worktreeId,
        fixturePath,
        path.join(scratch, 'close-sibling.log')
      )

      const webFirst = toWebTerminalSurfaceTabId(first.tabId)
      const webSibling = toWebTerminalSurfaceTabId(sibling.tabId)

      client = await launchPairedElectronClient(host.offer, testInfo, 'server-close-cases')
      await waitForDesktopWorktree(client.page, worktreeId)
      await openTab(client, worktreeId, webFirst)

      const initialTree = await expectFrameDrawnTreeMatchesServer(
        host,
        client,
        worktreeId,
        'Desktop never drew the split tab and sibling from frames'
      )
      const splitTabNode = initialTree.flatMap((g) => g.tabs).find((t) => t.id === webFirst)
      expect(splitTabNode?.panes).toHaveLength(2)
      const boundSplit = await expectPanesBoundToHandles(
        host,
        client,
        worktreeId,
        first.tabId,
        splitTabNode!.panes
      )
      const survivingRemotePty = boundSplit[first.leafId]!

      await test.step('server closes one pane of the split tab: desktop drops the dead pane PTY binding', async () => {
        await host.client.call('terminal.close', { terminal: secondHandle })
        const afterPaneClose = await expectFrameDrawnTreeMatchesServer(
          host,
          client!,
          worktreeId,
          'Desktop never dropped the closed split pane'
        )
        const remaining = afterPaneClose.flatMap((g) => g.tabs).find((t) => t.id === webFirst)
        expect(remaining?.panes).toEqual([first.leafId])
        await expect
          .poll(
            () =>
              client!.page.evaluate(
                (id) => window.__store!.getState().ptyIdsByTabId[id] ?? null,
                webFirst
              ),
            {
              timeout: 30_000,
              message: 'Closing one pane of a split tab left its dead PTY binding in ptyIdsByTabId'
            }
          )
          .toEqual([survivingRemotePty])
      })

      await test.step('server closes the focused tab while a sibling exists', async () => {
        await host.client.call('layout.apply', {
          command: { type: 'closeTabs', workspace: worktreeId, tabIds: [first.tabId] }
        })
        await expectFrameDrawnTreeMatchesServer(
          host,
          client!,
          worktreeId,
          'Desktop never dropped the focused closed tab'
        )
        await expect
          .poll(() => readTabState(client!.page, worktreeId, webFirst), { timeout: 30_000 })
          .toMatchObject({
            tabIds: [webSibling],
            layoutPresent: false,
            ptyIds: null,
            scrollbackPresent: false,
            paneManagerPresent: false
          })
        const afterFocus = await readTabState(client!.page, worktreeId, webFirst)
        expect(afterFocus.activeTabId).not.toBe(webFirst)
      })

      await test.step('server closes the last focused tab in the active workspace', async () => {
        await openTab(client!, worktreeId, webSibling)
        await host.client.call('layout.apply', {
          command: { type: 'closeTabs', workspace: worktreeId, tabIds: [sibling.tabId] }
        })
        await expectFrameDrawnTreeMatchesServer(
          host,
          client!,
          worktreeId,
          'Desktop never dropped the last focused tab'
        )
        await expect
          .poll(() => readTabState(client!.page, worktreeId, webSibling), {
            timeout: 30_000,
            message: 'Closing the last focused tab left stale activeTabId or bindings behind'
          })
          .toEqual({
            tabIds: [],
            activeTabId: null,
            layoutPresent: false,
            ptyIds: null,
            scrollbackPresent: false,
            paneManagerPresent: false,
            paneStarts: []
          })
      })

      await test.step('server closes a tab mid-start before it finishes mounting', async () => {
        const midStartId = `tab-${randomUUID()}`
        const webMidStart = toWebTerminalSurfaceTabId(midStartId)
        await host.client.call('layout.apply', {
          command: {
            type: 'createTerminalTab',
            workspace: worktreeId,
            tabId: midStartId,
            leafId: randomUUID()
          }
        })
        await host.client.call('layout.apply', {
          command: { type: 'closeTabs', workspace: worktreeId, tabIds: [midStartId] }
        })
        await expectFrameDrawnTreeMatchesServer(
          host,
          client!,
          worktreeId,
          'Desktop never converged after mid-start close'
        )
        await expect
          .poll(() => readTabState(client!.page, worktreeId, webMidStart), { timeout: 30_000 })
          .toMatchObject({
            tabIds: [],
            layoutPresent: false,
            ptyIds: null,
            paneManagerPresent: false,
            paneStarts: []
          })
      })
    } finally {
      await Promise.allSettled([client?.dispose(), host.dispose()])
    }
  })

  test('server closes and recreates a tab with the same id both live and while desktop is disconnected', async ({
    testRepoPath
  }, testInfo) => {
    test.setTimeout(360_000)
    const host = await launchHeadlessPairedRuntimeHost({ pinnedServePort: true })
    let client: PairedElectronClient | null = null
    try {
      const added = await host.client.call<{ repo: { id: string } }>('repo.add', {
        path: testRepoPath,
        kind: 'folder'
      })
      const worktreeId = await waitForWorktree(host, added.result.repo.id)
      const reusedHostId = `tab-${randomUUID()}`
      const webTabId = toWebTerminalSurfaceTabId(reusedHostId)

      await host.client.call('layout.apply', {
        command: {
          type: 'createTerminalTab',
          workspace: worktreeId,
          tabId: reusedHostId,
          leafId: randomUUID()
        }
      })

      client = await launchPairedElectronClient(host.offer, testInfo, 'same-id-recreate')
      await waitForDesktopWorktree(client.page, worktreeId)
      await openTab(client, worktreeId, webTabId)

      let firstHandle = ''
      await expect
        .poll(
          async () => {
            const handles = await readHostHandles(host, worktreeId, reusedHostId)
            firstHandle = Object.values(handles).find((h): h is string => Boolean(h)) ?? ''
            return firstHandle
          },
          { timeout: 30_000 }
        )
        .not.toBe('')

      await host.client.call('terminal.send', {
        terminal: firstHandle,
        text: 'echo FIRST_INCARNATION_MARKER',
        enter: true
      })
      await expect
        .poll(() => readPairedPaneContent(client!.page, webTabId), { timeout: 30_000 })
        .toContain('FIRST_INCARNATION_MARKER')

      const firstRemotePty = await client.page.evaluate(
        (id) => window.__store!.getState().ptyIdsByTabId[id]?.[0] ?? null,
        webTabId
      )
      expect(firstRemotePty).toBeTruthy()

      await test.step('live close then recreate with the exact same tab id', async () => {
        await host.client.call('layout.apply', {
          command: { type: 'closeTabs', workspace: worktreeId, tabIds: [reusedHostId] }
        })
        await expect
          .poll(() => readTabState(client!.page, worktreeId, webTabId), { timeout: 30_000 })
          .toMatchObject({ tabIds: [], ptyIds: null, layoutPresent: false })

        await host.client.call('layout.apply', {
          command: {
            type: 'createTerminalTab',
            workspace: worktreeId,
            tabId: reusedHostId,
            leafId: randomUUID()
          }
        })
        await expectFrameDrawnTreeMatchesServer(
          host,
          client!,
          worktreeId,
          'Desktop never drew the recreated same-id tab'
        )
        await openTab(client!, worktreeId, webTabId)

        let secondHandle = ''
        await expect
          .poll(
            async () => {
              const handles = await readHostHandles(host, worktreeId, reusedHostId)
              const h = Object.values(handles).find((v): v is string => Boolean(v)) ?? ''
              secondHandle = h !== firstHandle ? h : ''
              return secondHandle
            },
            { timeout: 30_000 }
          )
          .not.toBe('')

        await host.client.call('terminal.send', {
          terminal: secondHandle,
          text: 'echo SECOND_INCARNATION_MARKER',
          enter: true
        })
        await expect
          .poll(() => readPairedPaneContent(client!.page, webTabId), { timeout: 30_000 })
          .toContain('SECOND_INCARNATION_MARKER')

        const ptyIds = await client!.page.evaluate(
          (id) => window.__store!.getState().ptyIdsByTabId[id] ?? [],
          webTabId
        )
        expect(ptyIds).not.toContain(firstRemotePty)
      })

      await test.step('close and recreate same tab id while desktop is disconnected', async () => {
        const secondRemotePty = await client!.page.evaluate(
          (id) => window.__store!.getState().ptyIdsByTabId[id]?.[0] ?? null,
          webTabId
        )
        const userDataDir = client!.userDataDir
        await client!.quitPreservingProfile()
        client = null

        await host.client.call('layout.apply', {
          command: { type: 'closeTabs', workspace: worktreeId, tabIds: [reusedHostId] }
        })
        await host.client.call('layout.apply', {
          command: {
            type: 'createTerminalTab',
            workspace: worktreeId,
            tabId: reusedHostId,
            leafId: randomUUID()
          }
        })

        client = await launchPairedElectronClient(host.offer, testInfo, 'same-id-recreate', {
          reuseUserDataDir: userDataDir
        })
        await waitForDesktopWorktree(client.page, worktreeId)
        await expectFrameDrawnTreeMatchesServer(
          host,
          client,
          worktreeId,
          'Desktop did not match recreated same-id tab after reconnect'
        )
        await openTab(client, worktreeId, webTabId)

        let thirdHandle = ''
        await expect
          .poll(
            async () => {
              const handles = await readHostHandles(host, worktreeId, reusedHostId)
              thirdHandle = Object.values(handles).find((v): v is string => Boolean(v)) ?? ''
              return thirdHandle
            },
            { timeout: 30_000 }
          )
          .not.toBe('')

        await host.client.call('terminal.send', {
          terminal: thirdHandle,
          text: 'echo THIRD_INCARNATION_MARKER',
          enter: true
        })
        await expect
          .poll(() => readPairedPaneContent(client!.page, webTabId), {
            timeout: 20_000,
            message: 'Recreated same-id tab never attached to the new PTY after reconnect'
          })
          .toContain('THIRD_INCARNATION_MARKER')

        await expect
          .poll(
            () =>
              client!.page.evaluate(
                ({ ws, id, oldPty }) => {
                  const state = window.__store!.getState()
                  const rowPtyId =
                    (state.tabsByWorktree[ws] ?? []).find((t) => t.id === id)?.ptyId ?? null
                  const list = state.ptyIdsByTabId[id] ?? []
                  return {
                    keptOldInList: oldPty !== null && list.includes(oldPty),
                    keptOldOnRow: oldPty !== null && rowPtyId === oldPty
                  }
                },
                { ws: worktreeId, id: webTabId, oldPty: secondRemotePty }
              ),
            {
              timeout: 15_000,
              message:
                'Reconnected desktop kept the closed tab’s stale PTY binding after same-id recreate while disconnected'
            }
          )
          .toEqual({ keptOldInList: false, keptOldOnRow: false })
      })
    } finally {
      await Promise.allSettled([client?.dispose(), host.dispose()])
    }
  })
})
