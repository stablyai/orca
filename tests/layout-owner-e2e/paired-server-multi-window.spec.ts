// Multi-window paired-server E2E on a `layout.remoteClient.v1` server:
// Opens main + popped-out paired workspace window + tab window on one server and verifies:
//   1. Only 1 upstream `layout.subscribe` subscription on the server (0 added by secondary windows).
//   2. Independent `layout.reportView` active groups per window (keyed by viewId; switching focus
//      in main does not clobber the pop-out window's CLI file-open target group).
//   3. Tab moves between windows succeed without losing tabs or showing a tab in two windows.
//   4. 0 writes to `runtime:<envId>` in desktop's `profile-state.db`.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import type { PublishedWorkspaceLayout } from '../../src/shared/workspace-layout/published-layout/workspace-layout-published'
import {
  HOST_TERMINAL_SURFACE_SEPARATOR,
  toWebTerminalSurfaceTabId
} from '../../src/shared/workspace-layout/terminal-surface-id'
import { expect, test } from './helpers/orca-app'
import {
  launchHeadlessPairedRuntimeHost,
  type HeadlessPairedRuntimeHost
} from './helpers/headless-paired-runtime-host'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'
import {
  expectFrameDrawnTreeMatchesServer,
  readServerLayout
} from './helpers/paired-desktop-server-layout'
import { openTab, waitForWorktree } from './helpers/paired-desktop-server-terminal-tab'
import {
  launchPairedElectronClient,
  type PairedElectronClient
} from './helpers/paired-electron-client'
import {
  flushDesktopSession,
  installRuntimePartitionWriteSpy,
  LAYOUT_REMOTE_CLIENT_CAPABILITY,
  readRuntimePartitionWriteSpy,
  readServerLayoutSubscriptionSeq,
  resetRuntimePartitionWriteSpy,
  snapshotPersistedRuntimePartition,
  stopRuntimePartitionWriteSpy
} from './helpers/paired-server-new-path-probes'

function groupOfTab(layout: PublishedWorkspaceLayout | null, tabId: string): string | null {
  return layout?.groups.find((group) => group.tabIds.includes(tabId))?.id ?? null
}

function groupOfFile(layout: PublishedWorkspaceLayout | null, fileName: string): string | null {
  const tab = layout?.tabs.find(
    (entry) =>
      entry.kind === 'editor' && decodeURIComponent(entry.entityId).endsWith(`/${fileName}`)
  )
  return tab ? groupOfTab(layout, tab.id) : null
}

async function createServerTerminal(
  host: HeadlessPairedRuntimeHost,
  worktreeId: string
): Promise<{ hostTabId: string; webTabId: string }> {
  const created = await host.client.call<{ tab: { id: string } }>('session.tabs.createTerminal', {
    worktree: `id:${worktreeId}`,
    activate: false,
    select: false,
    navigation: 'caller'
  })
  const hostTabId = created.result.tab.id.split(HOST_TERMINAL_SURFACE_SEPARATOR)[0]!
  return { hostTabId, webTabId: toWebTerminalSurfaceTabId(hostTabId) }
}

async function findPageByWindowKey(app: ElectronApplication, windowKey: string): Promise<Page> {
  let matched: Page | null = null
  await expect
    .poll(
      async () => {
        for (const candidate of app.windows()) {
          if (candidate.isClosed()) {
            continue
          }
          const key = await candidate
            .evaluate(() => window.api?.ownership?.windowKey ?? 'main')
            .catch(() => null)
          if (key === windowKey) {
            matched = candidate
            return true
          }
        }
        return false
      },
      { timeout: 30_000, message: `Window "${windowKey}" did not appear` }
    )
    .toBe(true)
  return matched!
}

async function claimNewWindow(
  mainPage: Page,
  item:
    | { readonly kind: 'workspace'; readonly hostId: string; readonly workspaceKey: string }
    | {
        readonly kind: 'tab'
        readonly hostId: string
        readonly workspaceKey: string
        readonly tabId: string
      }
): Promise<string> {
  const result = await mainPage.evaluate(async (claimItem) => {
    const response = await window.api.runtime.call({
      method: 'window.claim',
      params: {
        item: claimItem,
        target: 'new-window',
        cause: 'user',
        select: true
      }
    })
    const raw =
      response && typeof response === 'object' && 'result' in response ? response.result : null
    if (
      raw &&
      typeof raw === 'object' &&
      'ok' in raw &&
      raw.ok === true &&
      'windowKey' in raw &&
      typeof raw.windowKey === 'string'
    ) {
      return { ok: true as const, windowKey: raw.windowKey }
    }
    return { ok: false as const, raw }
  }, item)
  expect(result.ok, `window.claim failed: ${JSON.stringify(result)}`).toBe(true)
  if (!result.ok) {
    throw new Error(`window.claim failed: ${JSON.stringify(result)}`)
  }
  return result.windowKey
}

async function shownTabIds(page: Page, worktreeId: string): Promise<string[]> {
  return page.evaluate(
    (ws) => (window.__store?.getState().groupsByWorktree[ws] ?? []).flatMap((g) => g.tabOrder),
    worktreeId
  )
}

async function focusGroupInWindow(page: Page, worktreeId: string, groupId: string): Promise<void> {
  await page.evaluate(({ ws, g }) => window.__store!.getState().focusGroup(ws, g), {
    ws: worktreeId,
    g: groupId
  })
  await expect
    .poll(() =>
      page.evaluate(
        (ws) => window.__store!.getState().activeGroupIdByWorktree[ws] ?? null,
        worktreeId
      )
    )
    .toBe(groupId)
}

async function expectCliFileOpenLandsInGroup(args: {
  host: HeadlessPairedRuntimeHost
  repoDir: string
  worktreeId: string
  targetGroupId: string
  prefix: string
}): Promise<void> {
  let attempt = 0
  await expect
    .poll(
      async () => {
        const fileName = `${args.prefix}-${attempt++}.txt`
        writeFileSync(path.join(args.repoDir, fileName), `${fileName}\n`)
        await args.host.client.call('files.open', {
          worktree: `id:${args.worktreeId}`,
          relativePath: fileName
        })
        let landed: string | null = null
        await expect
          .poll(
            async () =>
              (landed = groupOfFile(await readServerLayout(args.host, args.worktreeId), fileName)),
            { timeout: 15_000 }
          )
          .not.toBeNull()
        return landed
      },
      {
        timeout: 30_000,
        intervals: [1_000],
        message: `CLI file open in ${args.worktreeId} never landed in group ${args.targetGroupId}`
      }
    )
    .toBe(args.targetGroupId)
}

test.describe('multi-window paired-server workspaces on layout.remoteClient.v1', () => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Needs the layout-owner path (ORCA_LAYOUT_OWNER=main)')

  test('pop-out workspace window and tab window share 1 upstream subscription, keep independent views, move tabs, and write 0 runtime:* rows', async ({
    testRepoPath
  }, testInfo) => {
    test.fail(
      true,
      'Requires PR 1-4 (layout.remoteClient.v1, desktop-main upstream layout stream, viewId-scoped layout.reportView, and frozen runtime:* writes)'
    )
    test.setTimeout(420_000)

    const secondRepoDir = mkdtempSync(path.join(os.tmpdir(), 'orca-e2e-paired-mw-b-'))
    mkdirSync(secondRepoDir, { recursive: true })
    const host = await launchHeadlessPairedRuntimeHost({ pinnedServePort: true })
    let client: PairedElectronClient | null = null
    try {
      const status = await host.client.call<{ capabilities?: string[] }>('status.get')
      expect(status.result.capabilities ?? []).toContain(LAYOUT_REMOTE_CLIENT_CAPABILITY)

      // Two workspaces on the same paired server:
      // - wsA (2 split groups) will be popped out into a dedicated workspace window.
      // - wsB (3 terminal tabs across 2 split groups) stays in main, with one tab popped out into a tab window.
      const addedA = await host.client.call<{ repo: { id: string } }>('repo.add', {
        path: testRepoPath,
        kind: 'folder'
      })
      const addedB = await host.client.call<{ repo: { id: string } }>('repo.add', {
        path: secondRepoDir,
        kind: 'folder'
      })
      const wsA = await waitForWorktree(host, addedA.result.repo.id)
      const wsB = await waitForWorktree(host, addedB.result.repo.id)

      const tabA1 = await createServerTerminal(host, wsA)
      const tabA2 = await createServerTerminal(host, wsA)
      let groupA1: string | null = null
      await expect
        .poll(
          async () => (groupA1 = groupOfTab(await readServerLayout(host, wsA), tabA1.hostTabId))
        )
        .not.toBeNull()
      await host.client.call('layout.apply', {
        command: {
          type: 'splitGroup',
          workspace: wsA,
          tabId: tabA2.hostTabId,
          besideGroupId: groupA1,
          direction: 'right'
        }
      })
      let groupsA: string[] = []
      await expect
        .poll(async () => {
          groupsA = (await readServerLayout(host, wsA))?.groups.map((g) => g.id) ?? []
          return groupsA.length
        })
        .toBe(2)

      const tabB1 = await createServerTerminal(host, wsB)
      const tabB2 = await createServerTerminal(host, wsB)
      const tabB3 = await createServerTerminal(host, wsB)
      let groupB1: string | null = null
      await expect
        .poll(
          async () => (groupB1 = groupOfTab(await readServerLayout(host, wsB), tabB1.hostTabId))
        )
        .not.toBeNull()
      await host.client.call('layout.apply', {
        command: {
          type: 'splitGroup',
          workspace: wsB,
          tabId: tabB3.hostTabId,
          besideGroupId: groupB1,
          direction: 'right'
        }
      })
      let groupsB: string[] = []
      await expect
        .poll(async () => {
          groupsB = (await readServerLayout(host, wsB))?.groups.map((g) => g.id) ?? []
          return groupsB.length
        })
        .toBe(2)

      client = await launchPairedElectronClient(host.offer, testInfo, 'paired-multi-window')
      const desktop = client
      const hostId = `runtime:${desktop.environmentId}`

      for (const ws of [wsA, wsB]) {
        await expect
          .poll(
            () =>
              desktop.page.evaluate(
                (id) =>
                  window.__store
                    ?.getState()
                    .allWorktrees()
                    .some((w) => w.id === id) ?? false,
                ws
              ),
            { timeout: 60_000 }
          )
          .toBe(true)
      }
      await openTab(desktop, wsB, tabB1.webTabId)
      await expectFrameDrawnTreeMatchesServer(
        host,
        desktop,
        wsB,
        'Main window never drew wsB from server frames'
      )

      // Baseline server subscription seq and runtime:* DB state before opening secondary windows.
      await flushDesktopSession(desktop.page)
      const persistedBefore = snapshotPersistedRuntimePartition(
        desktop.userDataDir,
        desktop.environmentId
      )
      await installRuntimePartitionWriteSpy(desktop.app, desktop.environmentId)
      await resetRuntimePartitionWriteSpy(desktop.app)
      const subSeqBeforeWindows = await readServerLayoutSubscriptionSeq(host.offer.pairingUrl)

      // 1. Pop out wsA into a workspace window, and pop out tabB2 of wsB into a tab window.
      const popoutWindowKey = await claimNewWindow(desktop.page, {
        kind: 'workspace',
        hostId,
        workspaceKey: wsA
      })
      const popoutPage = await findPageByWindowKey(desktop.app, popoutWindowKey)
      await popoutPage.waitForFunction(
        () => window.__store?.getState().workspaceSessionReady === true,
        null,
        { timeout: 30_000 }
      )
      await expect
        .poll(() => shownTabIds(popoutPage, wsA), {
          timeout: 60_000,
          message: 'Pop-out workspace window never drew wsA tabs'
        })
        .toEqual([tabA1.webTabId, tabA2.webTabId])

      const tabWindowKey = await claimNewWindow(desktop.page, {
        kind: 'tab',
        hostId,
        workspaceKey: wsB,
        tabId: tabB2.webTabId
      })
      const tabWindowPage = await findPageByWindowKey(desktop.app, tabWindowKey)
      await tabWindowPage.waitForFunction(
        () => window.__store?.getState().workspaceSessionReady === true,
        null,
        { timeout: 30_000 }
      )
      await expect
        .poll(() => shownTabIds(tabWindowPage, wsB), {
          timeout: 60_000,
          message: 'Tab window never showed popped-out tabB2'
        })
        .toEqual([tabB2.webTabId])
      await expect
        .poll(() => shownTabIds(desktop.page, wsB), {
          timeout: 30_000,
          message: 'Main window still showed popped-out tabB2 (duplicate display)'
        })
        .toEqual([tabB1.webTabId, tabB3.webTabId])

      // 2. Assert only 1 upstream layout.subscribe subscription on the server (0 opened by the 2 new windows).
      const subSeqAfterWindows = await readServerLayoutSubscriptionSeq(host.offer.pairingUrl)
      expect(
        subSeqAfterWindows - subSeqBeforeWindows,
        'Opening pop-out and tab windows must not open extra upstream layout.subscribe streams on the server'
      ).toBe(1)
      const spyAfterOpen = await readRuntimePartitionWriteSpy(desktop.app)
      expect(
        spyAfterOpen.rendererLayoutSubscribes,
        'Secondary renderers must receive fanned-out frames from desktop main, not direct layout.subscribe'
      ).toEqual([])

      // 3. Independent layout.reportView per window (viewId-scoped on the shared control connection).
      await focusGroupInWindow(popoutPage, wsA, groupsA[1]!)
      await focusGroupInWindow(desktop.page, wsB, groupsB[1]!)
      await expectCliFileOpenLandsInGroup({
        host,
        repoDir: testRepoPath,
        worktreeId: wsA,
        targetGroupId: groupsA[1]!,
        prefix: 'mw-view-a2'
      })
      await expectCliFileOpenLandsInGroup({
        host,
        repoDir: secondRepoDir,
        worktreeId: wsB,
        targetGroupId: groupsB[1]!,
        prefix: 'mw-view-b2'
      })

      // Switch main's active group in wsB; pop-out's active group in wsA must remain untouched.
      await focusGroupInWindow(desktop.page, wsB, groupsB[0]!)
      await expectCliFileOpenLandsInGroup({
        host,
        repoDir: testRepoPath,
        worktreeId: wsA,
        targetGroupId: groupsA[1]!,
        prefix: 'mw-view-a2-kept'
      })
      await expectCliFileOpenLandsInGroup({
        host,
        repoDir: secondRepoDir,
        worktreeId: wsB,
        targetGroupId: groupsB[0]!,
        prefix: 'mw-view-b1'
      })

      // 4. Move tabB3 from main into the tab window via window.moveTabs.
      const moveResult = await desktop.page.evaluate(
        async ({ hostId, workspaceKey, tabId, targetWindowKey }) => {
          const response = await window.api.runtime.call({
            method: 'window.moveTabs',
            params: {
              hostId,
              workspaceKey,
              tabIds: [tabId],
              target: { windowKey: targetWindowKey }
            }
          })
          return response && typeof response === 'object' && 'result' in response
            ? response.result
            : response
        },
        { hostId, workspaceKey: wsB, tabId: tabB3.webTabId, targetWindowKey: tabWindowKey }
      )
      expect(moveResult).toMatchObject({ ok: true })

      await expect
        .poll(() => shownTabIds(tabWindowPage, wsB), {
          timeout: 30_000,
          message: 'Tab window never received moved tabB3'
        })
        .toEqual(expect.arrayContaining([tabB2.webTabId, tabB3.webTabId]))
      await expect
        .poll(() => shownTabIds(desktop.page, wsB), {
          timeout: 30_000,
          message: 'Main window still showed moved tabB3'
        })
        .not.toContain(tabB3.webTabId)

      // 5. Assert 0 writes to runtime:<envId> in profile-state.db across all multi-window activity.
      await flushDesktopSession(desktop.page)
      const spyFinal = await readRuntimePartitionWriteSpy(desktop.app)
      expect(
        spyFinal.runtimeWrites.filter((write) => write.status === 'applied'),
        'Multi-window paired-server operations must write 0 applied updates to runtime:<envId>'
      ).toEqual([])
      expect(snapshotPersistedRuntimePartition(desktop.userDataDir, desktop.environmentId)).toEqual(
        persistedBefore
      )
      await stopRuntimePartitionWriteSpy(desktop.app)
    } finally {
      await client?.dispose()
      await host.dispose()
      rmSync(secondRepoDir, { recursive: true, force: true })
    }
  })
})
