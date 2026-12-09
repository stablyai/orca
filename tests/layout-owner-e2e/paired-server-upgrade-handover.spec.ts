// Paired-server upgrade/downgrade handover and offline relaunch E2E:
// 1. Offline relaunch (baseline, passes today): with the paired server unreachable, relaunching
//    desktop shows the same tab list as before quitting.
// 2. Live upgrade & downgrade handover (old -> new -> old, expected-fail until PRs 1-4 land):
//    server upgrades from ORCA_SERVER_LAYOUT_OWNER=window to main (layout.remoteClient.v1) on the
//    same data dir -> zero lost tabs or live PTYs, PublishedPane.terminalHandle populated,
//    desktop-only editor (with draft) and desktop-only browser tabs preserved on the server,
//    and 0 subsequent writes to runtime:<envId> in profile-state.db -> downgrade back to window
//    falls back cleanly without losing tabs or terminals.
// 3. Offline relaunch after layout.remoteClient.v1 cutover (expected-fail until PRs 1-4 land):
//    tabs created while pure-client mode is active still appear when desktop relaunches offline.
import { rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@stablyai/playwright-test'
import { LAYOUT_INTENTS_RUNTIME_CAPABILITY } from '../../src/shared/workspace-layout/published-layout/layout-intents-capability'
import type { RuntimeTerminalListResult } from '../../src/shared/terminal/runtime/runtime-terminal-contracts'
import {
  HOST_TERMINAL_SURFACE_SEPARATOR,
  toWebTerminalSurfaceTabId
} from '../../src/shared/workspace-layout/terminal-surface-id'
import { expect, test } from './helpers/orca-app'
import {
  launchHeadlessPairedRuntimeHost,
  type HeadlessPairedRuntimeHost
} from './helpers/headless-paired-runtime-host'
import {
  createHostCliTerminal,
  createRetentionFixtureDirectory,
  proveSameLivePty,
  readSink,
  writeRetentionFixture
} from './helpers/host-created-terminal-retention-oracle'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'
import {
  expectFrameDrawnTreeMatchesServer,
  isFrameDrawn,
  readServerLayout
} from './helpers/paired-desktop-server-layout'
import { openTab, waitForWorktree } from './helpers/paired-desktop-server-terminal-tab'
import {
  launchPairedElectronClient,
  type PairedElectronClient
} from './helpers/paired-electron-client'
import { readPairedPaneContent } from './helpers/paired-host-terminal'
import {
  flushDesktopSession,
  installRuntimePartitionWriteSpy,
  LAYOUT_REMOTE_CLIENT_CAPABILITY,
  readRuntimePartitionWriteSpy,
  readServerLayoutWithHandles,
  resetRuntimePartitionWriteSpy,
  snapshotPersistedRuntimePartition,
  stopRuntimePartitionWriteSpy
} from './helpers/paired-server-new-path-probes'

const scratch = createRetentionFixtureDirectory()
const fixturePath = writeRetentionFixture(scratch)

test.afterAll(() => {
  rmSync(scratch, { recursive: true, force: true })
})

type TabSummary = { readonly id: string; readonly kind: string }

async function readDesktopTabList(page: Page, worktreeId: string): Promise<TabSummary[]> {
  return page.evaluate((ws) => {
    const state = window.__store!.getState()
    const tabsById = new Map((state.unifiedTabsByWorktree[ws] ?? []).map((tab) => [tab.id, tab]))
    const ordered: TabSummary[] = []
    for (const group of state.groupsByWorktree[ws] ?? []) {
      for (const tabId of group.tabOrder) {
        const tab = tabsById.get(tabId)
        if (tab) {
          ordered.push({ id: tab.id, kind: tab.contentType })
        }
      }
    }
    return ordered
  }, worktreeId)
}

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

async function serverLivePtyIds(
  host: HeadlessPairedRuntimeHost,
  worktreeId: string
): Promise<string[]> {
  const listed = await host.client.call<RuntimeTerminalListResult>('terminal.list', {
    worktree: `id:${worktreeId}`
  })
  return listed.result.terminals
    .map((terminal) => terminal.ptyId)
    .filter((ptyId): ptyId is string => typeof ptyId === 'string' && ptyId.length > 0)
    .sort()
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

test.describe('paired-server upgrade handover and offline relaunch', () => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Needs the layout-owner path (ORCA_LAYOUT_OWNER=main)')

  test('offline relaunch: with the paired server unreachable, the desktop shows the same tab list', async ({
    testRepoPath
  }, testInfo) => {
    test.setTimeout(300_000)
    const fileName = 'offline-relaunch-note.md'
    const filePath = path.join(testRepoPath, fileName)
    writeFileSync(filePath, '# offline relaunch\n')

    const host = await launchHeadlessPairedRuntimeHost({ pinnedServePort: true })
    let hostRunning = true
    let client: PairedElectronClient | null = null
    try {
      const added = await host.client.call<{ repo: { id: string } }>('repo.add', {
        path: testRepoPath,
        kind: 'folder'
      })
      const worktreeId = await waitForWorktree(host, added.result.repo.id)
      const first = await host.client.call<{ tab: { id: string } }>('session.tabs.createTerminal', {
        worktree: `id:${worktreeId}`,
        activate: false,
        select: false,
        navigation: 'caller'
      })
      const second = await host.client.call<{ tab: { id: string } }>(
        'session.tabs.createTerminal',
        {
          worktree: `id:${worktreeId}`,
          activate: false,
          select: false,
          navigation: 'caller'
        }
      )
      const firstWebTabId = toWebTerminalSurfaceTabId(
        first.result.tab.id.split(HOST_TERMINAL_SURFACE_SEPARATOR)[0]!
      )
      const secondWebTabId = toWebTerminalSurfaceTabId(
        second.result.tab.id.split(HOST_TERMINAL_SURFACE_SEPARATOR)[0]!
      )

      client = await launchPairedElectronClient(host.offer, testInfo, 'offline-relaunch-baseline')
      await waitForDesktopWorktree(client.page, worktreeId)
      await openTab(client, worktreeId, firstWebTabId)

      await client.page.evaluate(
        ({ filePath, fileName, worktreeId, environmentId }) => {
          window.__store!.getState().openFile({
            filePath,
            relativePath: fileName,
            worktreeId,
            runtimeEnvironmentId: environmentId,
            language: 'markdown',
            mode: 'edit'
          })
        },
        { filePath, fileName, worktreeId, environmentId: client.environmentId }
      )

      await expect
        .poll(() => readDesktopTabList(client!.page, worktreeId), {
          timeout: 60_000,
          message: 'Desktop never settled both terminal tabs and the editor tab before quit'
        })
        .toEqual(
          expect.arrayContaining([
            { id: firstWebTabId, kind: 'terminal' },
            { id: secondWebTabId, kind: 'terminal' },
            expect.objectContaining({ kind: 'editor' })
          ])
        )
      const tabListBeforeQuit = await readDesktopTabList(client.page, worktreeId)
      await flushDesktopSession(client.page)

      const userDataDir = client.userDataDir
      await client.quitPreservingProfile()
      client = null

      // Make the paired server unreachable before desktop relaunches.
      await host.dispose()
      hostRunning = false

      client = await launchPairedElectronClient(host.offer, testInfo, 'offline-relaunch-baseline', {
        reuseUserDataDir: userDataDir,
        allowOffline: true
      })
      await client.page.evaluate(
        ({ id, envId }) => {
          const state = window.__store!.getState()
          state.setActiveView('terminal')
          state.setActiveWorktree(id, `runtime:${envId}`)
        },
        { id: worktreeId, envId: client.environmentId }
      )

      await expect
        .poll(() => readDesktopTabList(client!.page, worktreeId), {
          timeout: 30_000,
          message: 'Offline relaunch did not show the same tab list as before quitting'
        })
        .toEqual(tabListBeforeQuit)
    } finally {
      await client?.dispose()
      if (hostRunning) {
        await host.dispose()
      }
    }
  })

  test('upgrade and downgrade handover (old -> new -> old): zero lost tabs or terminals, desktop-only tabs preserved, zero runtime:* writes', async ({
    testRepoPath
  }, testInfo) => {
    test.fail(
      true,
      'Requires PR 1-4 (layout.remoteClient.v1, PublishedPane.terminalHandle, main-owned upstream layout stream, and frozen runtime:* writes)'
    )
    test.setTimeout(480_000)

    const editorFileName = 'upgrade-handover-draft.md'
    const editorFilePath = path.join(testRepoPath, editorFileName)
    const editorDraft = 'unsaved handover draft across old->new->old'
    writeFileSync(editorFilePath, '# saved on disk\n')

    const sinkPath = path.join(scratch, `upgrade-handover-${Date.now()}.log`)
    const host = await launchHeadlessPairedRuntimeHost({
      pinnedServePort: true,
      extraEnv: { ORCA_SERVER_LAYOUT_OWNER: 'window' }
    })
    let client: PairedElectronClient | null = null
    try {
      const oldStatus = await host.client.call<{ capabilities?: string[] }>('status.get')
      expect(oldStatus.result.capabilities ?? []).not.toContain(LAYOUT_INTENTS_RUNTIME_CAPABILITY)
      expect(oldStatus.result.capabilities ?? []).not.toContain(LAYOUT_REMOTE_CLIENT_CAPABILITY)

      const added = await host.client.call<{ repo: { id: string } }>('repo.add', {
        path: testRepoPath,
        kind: 'folder'
      })
      const worktreeId = await waitForWorktree(host, added.result.repo.id)
      const created = await createHostCliTerminal(
        async <TResult>(method: string, params: unknown) =>
          (await host.client.call<TResult>(method, params)).result,
        worktreeId,
        fixturePath,
        sinkPath
      )
      await host.client.call('terminal.split', { terminal: created.handle, direction: 'vertical' })
      const ptysBeforeUpgrade = await serverLivePtyIds(host, worktreeId)
      expect(ptysBeforeUpgrade).toHaveLength(2)

      const webTabId = toWebTerminalSurfaceTabId(
        created.tabId.split(HOST_TERMINAL_SURFACE_SEPARATOR)[0]!
      )

      client = await launchPairedElectronClient(host.offer, testInfo, 'upgrade-handover')
      const desktop = client
      await waitForDesktopWorktree(desktop.page, worktreeId)
      await openTab(desktop, worktreeId, webTabId)
      expect(await isFrameDrawn(desktop, worktreeId)).not.toBe(true)

      // Create desktop-only editor (with unsaved draft) and desktop-only browser tab on the old server.
      const desktopOnly = await desktop.page.evaluate(
        ({ filePath, fileName, draft, worktreeId, environmentId }) => {
          const state = window.__store!.getState()
          const fileId = state.openFile({
            filePath,
            relativePath: fileName,
            worktreeId,
            runtimeEnvironmentId: environmentId,
            language: 'markdown',
            mode: 'edit'
          })
          state.setEditorDraft(fileId, draft)
          state.markFileDirty(fileId, true)
          const editorTabId =
            (window.__store!.getState().unifiedTabsByWorktree[worktreeId] ?? []).find(
              (tab) => tab.entityId === fileId
            )?.id ?? null
          const browserTab = window
            .__store!.getState()
            .createBrowserTab(worktreeId, 'about:blank', {
              browserRuntimeEnvironmentId: null,
              title: 'handover-own-browser'
            })
          return { fileId, editorTabId, browserTabId: browserTab.id }
        },
        {
          filePath: editorFilePath,
          fileName: editorFileName,
          draft: editorDraft,
          worktreeId,
          environmentId: desktop.environmentId
        }
      )
      expect(desktopOnly.editorTabId).not.toBeNull()
      await flushDesktopSession(desktop.page)

      // Upgrade: restart the same server data dir on the main-owned path.
      await host.restartServeProcess({ extraEnv: { ORCA_SERVER_LAYOUT_OWNER: 'main' } })
      const upgradedStatus = await host.client.call<{ capabilities?: string[] }>('status.get')
      expect(upgradedStatus.result.capabilities ?? []).toContain(LAYOUT_REMOTE_CLIENT_CAPABILITY)

      await expectFrameDrawnTreeMatchesServer(
        host,
        desktop,
        worktreeId,
        'Desktop never converged to frame-drawn layout after server upgrade'
      )

      // Verify zero lost terminals: same live PTYs rebound, PublishedPane.terminalHandle populated, no respawn.
      expect(await serverLivePtyIds(host, worktreeId)).toEqual(ptysBeforeUpgrade)
      const readyLines = readSink(sinkPath)
        .split(/\r?\n/)
        .filter((line) => line.startsWith('READY:'))
      expect(readyLines).toEqual([`READY:${created.pid}`])

      const rawUpgradedLayout = await readServerLayoutWithHandles(host.offer.pairingUrl, worktreeId)
      const terminalTab = rawUpgradedLayout?.tabs.find((tab) => tab.kind === 'terminal')
      const liveHandles = (terminalTab?.terminal?.panes ?? []).map(
        (pane) => pane.terminalHandle ?? null
      )
      expect(liveHandles).toHaveLength(2)
      expect(liveHandles.every((handle) => typeof handle === 'string' && handle.length > 0)).toBe(
        true
      )

      await typeIntoPane(desktop.page, webTabId, created.leafId, 'UPGRADE_LIVE_ECHO')
      await expect
        .poll(() => readPairedPaneContent(desktop.page, webTabId), { timeout: 30_000 })
        .toContain('LINE:UPGRADE_LIVE_ECHO')

      // Verify desktop-only editor (with draft) and desktop-only browser tab reached the upgraded server.
      const serverLayout = await readServerLayout(host, worktreeId)
      expect(
        serverLayout?.tabs.some(
          (tab) =>
            tab.kind === 'editor' && decodeURIComponent(tab.entityId).includes(editorFileName)
        )
      ).toBe(true)
      expect(
        serverLayout?.browserTabs.some(
          (tab) => tab.id === desktopOnly.browserTabId && tab.clientHost?.desktopOnly === true
        )
      ).toBe(true)
      const draftAfterUpgrade = await desktop.page.evaluate(
        (fileId) => window.__store!.getState().editorDrafts[fileId] ?? null,
        desktopOnly.fileId
      )
      expect(draftAfterUpgrade).toBe(editorDraft)

      // Freeze check: 0 subsequent writes to runtime:<envId> in profile-state.db after upgrade cutover.
      await flushDesktopSession(desktop.page)
      const persistedBeforeEdits = snapshotPersistedRuntimePartition(
        desktop.userDataDir,
        desktop.environmentId
      )
      await installRuntimePartitionWriteSpy(desktop.app, desktop.environmentId)
      await resetRuntimePartitionWriteSpy(desktop.app)

      await desktop.page.evaluate(
        (tabId) => window.__store!.getState().setTabCustomTitle(tabId, 'renamed-on-pure-client'),
        webTabId
      )
      await host.client.call('session.tabs.createTerminal', {
        worktree: `id:${worktreeId}`,
        activate: false,
        select: false,
        navigation: 'caller'
      })
      await expectFrameDrawnTreeMatchesServer(
        host,
        desktop,
        worktreeId,
        'Post-upgrade mutations never settled on desktop'
      )
      await flushDesktopSession(desktop.page)

      const spyResult = await readRuntimePartitionWriteSpy(desktop.app)
      expect(
        spyResult.runtimeWrites.filter((write) => write.status === 'applied'),
        'Pure-client paired server must write 0 applied session updates to runtime:<envId>'
      ).toEqual([])
      expect(snapshotPersistedRuntimePartition(desktop.userDataDir, desktop.environmentId)).toEqual(
        persistedBeforeEdits
      )
      await stopRuntimePartitionWriteSpy(desktop.app)

      // Downgrade: restart the same server data dir back to ORCA_SERVER_LAYOUT_OWNER=window.
      await host.restartServeProcess({ extraEnv: { ORCA_SERVER_LAYOUT_OWNER: 'window' } })
      const downgradedStatus = await host.client.call<{ capabilities?: string[] }>('status.get')
      expect(downgradedStatus.result.capabilities ?? []).not.toContain(
        LAYOUT_REMOTE_CLIENT_CAPABILITY
      )

      await expect
        .poll(() => isFrameDrawn(desktop, worktreeId), {
          timeout: 60_000,
          message: 'Desktop never exited pure-client frame mode after server downgrade'
        })
        .not.toBe(true)

      await proveSameLivePty(
        async <TResult>(method: string, params: unknown) =>
          (await host.client.call<TResult>(method, params)).result,
        created,
        'DOWNGRADE_LIVE_ECHO'
      )
      const keptAfterDowngrade = await desktop.page.evaluate(
        ({ worktreeId, fileId, browserTabId }) => {
          const state = window.__store!.getState()
          return {
            hasEditor: state.openFiles.some(
              (file) => file.worktreeId === worktreeId && file.id === fileId
            ),
            draft: state.editorDrafts[fileId] ?? null,
            hasBrowser: (state.browserTabsByWorktree[worktreeId] ?? []).some(
              (tab) => tab.id === browserTabId
            )
          }
        },
        {
          worktreeId,
          fileId: desktopOnly.fileId,
          browserTabId: desktopOnly.browserTabId
        }
      )
      expect(keptAfterDowngrade).toEqual({
        hasEditor: true,
        draft: editorDraft,
        hasBrowser: true
      })
    } finally {
      await client?.dispose()
      await host.dispose()
    }
  })

  test('offline relaunch on layout.remoteClient.v1 server: desktop still shows the same tab list when server is unreachable', async ({
    testRepoPath
  }, testInfo) => {
    test.fail(
      true,
      'Requires PR 1-4 (layout.remoteClient.v1 pure-client path with offline relaunch tab list preservation)'
    )
    test.setTimeout(300_000)

    const host = await launchHeadlessPairedRuntimeHost({ pinnedServePort: true })
    let hostRunning = true
    let client: PairedElectronClient | null = null
    try {
      const status = await host.client.call<{ capabilities?: string[] }>('status.get')
      expect(status.result.capabilities ?? []).toContain(LAYOUT_REMOTE_CLIENT_CAPABILITY)

      const added = await host.client.call<{ repo: { id: string } }>('repo.add', {
        path: testRepoPath,
        kind: 'folder'
      })
      const worktreeId = await waitForWorktree(host, added.result.repo.id)
      const first = await host.client.call<{ tab: { id: string } }>('session.tabs.createTerminal', {
        worktree: `id:${worktreeId}`,
        activate: false,
        select: false,
        navigation: 'caller'
      })
      const firstWebTabId = toWebTerminalSurfaceTabId(
        first.result.tab.id.split(HOST_TERMINAL_SURFACE_SEPARATOR)[0]!
      )

      client = await launchPairedElectronClient(
        host.offer,
        testInfo,
        'offline-relaunch-pure-client'
      )
      await waitForDesktopWorktree(client.page, worktreeId)
      await openTab(client, worktreeId, firstWebTabId)
      await expectFrameDrawnTreeMatchesServer(
        host,
        client,
        worktreeId,
        'Desktop never entered frame-drawn mode on pure-client server'
      )

      // Create a second tab after pure-client cutover; offline relaunch must still show both tabs.
      const second = await host.client.call<{ tab: { id: string } }>(
        'session.tabs.createTerminal',
        {
          worktree: `id:${worktreeId}`,
          activate: false,
          select: false,
          navigation: 'caller'
        }
      )
      const secondWebTabId = toWebTerminalSurfaceTabId(
        second.result.tab.id.split(HOST_TERMINAL_SURFACE_SEPARATOR)[0]!
      )
      await expectFrameDrawnTreeMatchesServer(
        host,
        client,
        worktreeId,
        'Post-cutover tab never appeared on desktop before offline quit'
      )
      const tabListBeforeQuit = await readDesktopTabList(client.page, worktreeId)
      expect(tabListBeforeQuit).toEqual([
        { id: firstWebTabId, kind: 'terminal' },
        { id: secondWebTabId, kind: 'terminal' }
      ])
      await flushDesktopSession(client.page)

      const userDataDir = client.userDataDir
      await client.quitPreservingProfile()
      client = null

      await host.dispose()
      hostRunning = false

      client = await launchPairedElectronClient(
        host.offer,
        testInfo,
        'offline-relaunch-pure-client',
        { reuseUserDataDir: userDataDir, allowOffline: true }
      )
      await client.page.evaluate(
        ({ id, envId }) => {
          const state = window.__store!.getState()
          state.setActiveView('terminal')
          state.setActiveWorktree(id, `runtime:${envId}`)
        },
        { id: worktreeId, envId: client.environmentId }
      )
      await expect
        .poll(() => readDesktopTabList(client!.page, worktreeId), {
          timeout: 30_000,
          message: 'Offline relaunch after pure-client cutover did not preserve the tab list'
        })
        .toEqual(tabListBeforeQuit)
    } finally {
      await client?.dispose()
      if (hostRunning) {
        await host.dispose()
      }
    }
  })
})
