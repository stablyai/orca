/**
 * Switch-on paired desktop + windowless `orca serve` (ORCA_LAYOUT_OWNER=main, ORCA_SERVER_LAYOUT_OWNER=main):
 * 1) A CLI terminal created on an unopened workspace while the desktop is disconnected shows on
 *    reconnect with its output.
 * 2) A server restart while a tab is open on the desktop rebinds cleanly with no ghost or lost terminal.
 */
import { mkdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@stablyai/playwright-test'
import { toWebTerminalSurfaceTabId } from '../../src/shared/workspace-layout/terminal-surface-id'
import { expect, test } from './helpers/orca-app'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import {
  createHostCliTerminal,
  createRetentionFixtureDirectory,
  proveSameLivePty,
  readSink,
  writeRetentionFixture
} from './helpers/host-created-terminal-retention-oracle'
import {
  launchPairedElectronClient,
  type PairedElectronClient
} from './helpers/paired-electron-client'
import {
  expectFrameDrawnTreeMatchesServer,
  isFrameDrawn
} from './helpers/paired-desktop-server-layout'
import {
  expectPanesBoundToHandles,
  openTab,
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

async function typeIntoPane(
  page: Page,
  webTabId: string,
  leafId: string,
  text: string
): Promise<void> {
  await page.evaluate(
    ({ webTabId, leafId }) => {
      const pane = window.__paneManagers
        ?.get(webTabId)
        ?.getPanes?.()
        .find((entry) => entry.container.dataset.leafId === leafId)
      const input = pane?.container.querySelector('.xterm-helper-textarea')
      if (!pane || !(input instanceof HTMLTextAreaElement)) {
        throw new Error(`pane ${leafId} has no terminal input`)
      }
      pane.terminal.focus()
      input.focus()
    },
    { webTabId, leafId }
  )
  await page.keyboard.type(text)
  await page.keyboard.press('Enter')
}

test.describe('paired desktop disconnect reconnect and serve restart on layout frames', () => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Needs the layout-owner path (ORCA_LAYOUT_OWNER=main)')

  test('shows a CLI terminal created on an unopened workspace while desktop was disconnected, with output', async ({
    testRepoPath
  }, testInfo) => {
    test.setTimeout(360_000)
    const host = await launchHeadlessPairedRuntimeHost({ pinnedServePort: true })
    let client: PairedElectronClient | null = null
    const unopenedDir = path.join(scratch, `unopened-${Date.now()}`)
    mkdirSync(unopenedDir, { recursive: true })
    try {
      const visitedAdded = await host.client.call<{ repo: { id: string } }>('repo.add', {
        path: testRepoPath,
        kind: 'folder'
      })
      const unopenedAdded = await host.client.call<{ repo: { id: string } }>('repo.add', {
        path: unopenedDir,
        kind: 'folder'
      })
      const visitedWs = await waitForWorktree(host, visitedAdded.result.repo.id)
      const unopenedWs = await waitForWorktree(host, unopenedAdded.result.repo.id)

      const seedTab = await createHostCliTerminal(
        async <TResult>(method: string, params: unknown) =>
          (await host.client.call<TResult>(method, params)).result,
        visitedWs,
        fixturePath,
        path.join(scratch, 'disconnect-seed.log')
      )

      client = await launchPairedElectronClient(host.offer, testInfo, 'disconnect-cli')
      await waitForDesktopWorktree(client.page, visitedWs)
      await waitForDesktopWorktree(client.page, unopenedWs)
      await openTab(client, visitedWs, toWebTerminalSurfaceTabId(seedTab.tabId))
      await expectFrameDrawnTreeMatchesServer(
        host,
        client,
        visitedWs,
        'Desktop never drew the visited workspace from frames before disconnect'
      )

      // Disconnect the paired desktop while preserving its pairing profile.
      const userDataDir = client.userDataDir
      await client.quitPreservingProfile()
      client = null

      // While desktop is offline, create a CLI terminal in the unopened workspace and emit output.
      const offlineSink = path.join(scratch, 'disconnect-offline-cli.log')
      const offlineCli = await createHostCliTerminal(
        async <TResult>(method: string, params: unknown) =>
          (await host.client.call<TResult>(method, params)).result,
        unopenedWs,
        fixturePath,
        offlineSink
      )
      await host.client.call('terminal.send', {
        terminal: offlineCli.handle,
        text: 'OFFLINE_CLI_OUTPUT_MARKER',
        enter: true
      })
      await expect
        .poll(() => readSink(offlineSink), { timeout: 30_000 })
        .toContain('LINE:OFFLINE_CLI_OUTPUT_MARKER')

      // Reconnect the paired desktop.
      client = await launchPairedElectronClient(host.offer, testInfo, 'disconnect-cli', {
        reuseUserDataDir: userDataDir
      })
      await waitForDesktopWorktree(client.page, unopenedWs)

      const webCliTabId = toWebTerminalSurfaceTabId(offlineCli.tabId)
      // Must appear in the unopened workspace's store from frames BEFORE the user clicks into it.
      await expect
        .poll(
          async () => ({
            frameDrawn: await isFrameDrawn(client!, unopenedWs),
            tabs: await client!.page.evaluate(
              (ws) => (window.__store?.getState().tabsByWorktree[ws] ?? []).map((t) => t.id),
              unopenedWs
            )
          }),
          {
            timeout: 60_000,
            message: 'Offline CLI terminal never showed on unopened workspace after reconnect'
          }
        )
        .toEqual({ frameDrawn: true, tabs: [webCliTabId] })

      // Open the workspace and tab: the output printed while disconnected must appear, and the PTY stays live.
      await openTab(client, unopenedWs, webCliTabId)
      await expect
        .poll(() => readPairedPaneContent(client!.page, webCliTabId), {
          timeout: 30_000,
          message: 'Reconnected terminal did not show output written while disconnected'
        })
        .toContain('LINE:OFFLINE_CLI_OUTPUT_MARKER')

      await proveSameLivePty(
        async <TResult>(method: string, params: unknown) =>
          (await host.client.call<TResult>(method, params)).result,
        offlineCli,
        'ONLINE_AFTER_RECONNECT'
      )
    } finally {
      await Promise.allSettled([client?.dispose(), host.dispose()])
    }
  })

  test('rebinds an open desktop tab across a server restart with no ghost or lost terminal', async ({
    testRepoPath
  }, testInfo) => {
    test.setTimeout(360_000)
    const host = await launchHeadlessPairedRuntimeHost({ pinnedServePort: true })
    let client: PairedElectronClient | null = null
    const secondDir = path.join(scratch, `restart-unopened-${Date.now()}`)
    mkdirSync(secondDir, { recursive: true })
    try {
      const openAdded = await host.client.call<{ repo: { id: string } }>('repo.add', {
        path: testRepoPath,
        kind: 'folder'
      })
      const unopenedAdded = await host.client.call<{ repo: { id: string } }>('repo.add', {
        path: secondDir,
        kind: 'folder'
      })
      const openWs = await waitForWorktree(host, openAdded.result.repo.id)
      const unopenedWs = await waitForWorktree(host, unopenedAdded.result.repo.id)

      const openSink = path.join(scratch, 'restart-open.log')
      const openCli = await createHostCliTerminal(
        async <TResult>(method: string, params: unknown) =>
          (await host.client.call<TResult>(method, params)).result,
        openWs,
        fixturePath,
        openSink
      )
      const unopenedSink = path.join(scratch, 'restart-unopened.log')
      const unopenedCli = await createHostCliTerminal(
        async <TResult>(method: string, params: unknown) =>
          (await host.client.call<TResult>(method, params)).result,
        unopenedWs,
        fixturePath,
        unopenedSink
      )

      client = await launchPairedElectronClient(host.offer, testInfo, 'restart-rebind')
      await waitForDesktopWorktree(client.page, openWs)
      await waitForDesktopWorktree(client.page, unopenedWs)

      const openWebTabId = toWebTerminalSurfaceTabId(openCli.tabId)
      const unopenedWebTabId = toWebTerminalSurfaceTabId(unopenedCli.tabId)
      await openTab(client, openWs, openWebTabId)
      await expectFrameDrawnTreeMatchesServer(
        host,
        client,
        openWs,
        'Open workspace never drew from frames before restart'
      )
      await expectPanesBoundToHandles(host, client, openWs, openCli.tabId, [openCli.leafId])
      await typeIntoPane(client.page, openWebTabId, openCli.leafId, 'BEFORE_RESTART_ECHO')
      await expect
        .poll(() => readPairedPaneContent(client!.page, openWebTabId), { timeout: 30_000 })
        .toContain('LINE:BEFORE_RESTART_ECHO')

      await host.restartServeProcess()

      // Both open and unopened workspaces must match the server with no ghost or lost tabs.
      const openTree = await expectFrameDrawnTreeMatchesServer(
        host,
        client,
        openWs,
        'Open workspace did not converge after serve restart'
      )
      expect(openTree.flatMap((g) => g.tabs.map((t) => t.id))).toEqual([openWebTabId])

      const unopenedTree = await expectFrameDrawnTreeMatchesServer(
        host,
        client,
        unopenedWs,
        'Unopened workspace lost its tab across serve restart'
      )
      expect(unopenedTree.flatMap((g) => g.tabs.map((t) => t.id))).toEqual([unopenedWebTabId])

      const bound = await expectPanesBoundToHandles(host, client, openWs, openCli.tabId, [
        openCli.leafId
      ])
      const liveRemotePty = bound[openCli.leafId]!

      // No stale pre-restart PTY binding left alongside the live handle in ptyIdsByTabId.
      await expect
        .poll(
          () =>
            client!.page.evaluate(
              ({ ws, tabId }) => {
                const state = window.__store!.getState()
                return {
                  rowPtyId:
                    (state.tabsByWorktree[ws] ?? []).find((t) => t.id === tabId)?.ptyId ?? null,
                  ptyList: state.ptyIdsByTabId[tabId] ?? []
                }
              },
              { ws: openWs, tabId: openWebTabId }
            ),
          {
            timeout: 30_000,
            message: 'Rebound tab kept stale or missing ptyIdsByTabId after restart'
          }
        )
        .toEqual({ rowPtyId: liveRemotePty, ptyList: [liveRemotePty] })

      await typeIntoPane(client.page, openWebTabId, openCli.leafId, 'AFTER_RESTART_ECHO')
      await expect
        .poll(() => readPairedPaneContent(client!.page, openWebTabId), { timeout: 30_000 })
        .toContain('LINE:AFTER_RESTART_ECHO')
      const readyLines = readSink(openSink)
        .split(/\r?\n/)
        .filter((line) => line.startsWith('READY:'))
      expect(
        readyLines,
        'Serve restart must reattach the original PTY, not spawn a replacement'
      ).toEqual([`READY:${openCli.pid}`])

      // Unopened workspace's terminal still attaches cleanly when opened after restart.
      await openTab(client, unopenedWs, unopenedWebTabId)
      await expectPanesBoundToHandles(host, client, unopenedWs, unopenedCli.tabId, [
        unopenedCli.leafId
      ])
    } finally {
      await Promise.allSettled([client?.dispose(), host.dispose()])
    }
  })
})
