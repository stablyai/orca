/**
 * Switch-on scale check (ORCA_LAYOUT_OWNER=main, ORCA_SERVER_LAYOUT_OWNER=main):
 * A paired server with 200 workspaces keeps desktop startup and frame apply reasonable, and
 * starts nothing (no PTY spawns, no pane managers, no live bindings) in unopened workspaces.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { RuntimeTerminalListResult } from '../../src/shared/terminal/runtime/runtime-terminal-contracts'
import { toWebTerminalSurfaceTabId } from '../../src/shared/workspace-layout/terminal-surface-id'
import { expect, test } from './helpers/orca-app'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import {
  launchPairedElectronClient,
  type PairedElectronClient
} from './helpers/paired-electron-client'
import { isFrameDrawn } from './helpers/paired-desktop-server-layout'
import { openTab, waitForWorktree } from './helpers/paired-desktop-server-terminal-tab'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'

const WORKSPACE_COUNT = 200

test.describe('paired desktop with 200 server workspaces stays responsive and lazy', () => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Needs the layout-owner path (ORCA_LAYOUT_OWNER=main)')

  test('startup and frame apply stay reasonable and nothing starts in unopened workspaces', async ({
    testRepoPath: _unused
  }, testInfo) => {
    void _unused
    test.setTimeout(360_000)
    const rootDir = mkdtempSync(path.join(os.tmpdir(), 'orca-e2e-200-ws-'))
    const host = await launchHeadlessPairedRuntimeHost()
    let client: PairedElectronClient | null = null
    try {
      const worktreeIds: string[] = []
      for (let i = 0; i < WORKSPACE_COUNT; i += 1) {
        const dir = path.join(rootDir, `ws-${String(i).padStart(3, '0')}`)
        mkdirSync(dir, { recursive: true })
        const added = await host.client.call<{ repo: { id: string } }>('repo.add', {
          path: dir,
          kind: 'folder'
        })
        worktreeIds.push(await waitForWorktree(host, added.result.repo.id))
      }
      expect(worktreeIds).toHaveLength(WORKSPACE_COUNT)

      const visitedWs = worktreeIds[0]!
      const unopenedWithTabWs = worktreeIds[WORKSPACE_COUNT - 1]!
      const unopenedLiveUpdateWs = worktreeIds[WORKSPACE_COUNT - 2]!

      // Seed only 2 real CLI terminals (visited + one unopened) to prove unopened workspaces stay lazy.
      const visitedCreated = await host.client.call<{ terminal: { tabId?: string } }>(
        'terminal.create',
        { worktree: `id:${visitedWs}`, focus: false, activate: false, presentation: 'background' }
      )
      const unopenedCreated = await host.client.call<{ terminal: { tabId?: string } }>(
        'terminal.create',
        {
          worktree: `id:${unopenedWithTabWs}`,
          focus: false,
          activate: false,
          presentation: 'background'
        }
      )
      const visitedWebTab = toWebTerminalSurfaceTabId(visitedCreated.result.terminal.tabId!)
      const unopenedWebTab = toWebTerminalSurfaceTabId(unopenedCreated.result.terminal.tabId!)

      const startupStart = Date.now()
      client = await launchPairedElectronClient(host.offer, testInfo, 'many-workspaces-200')
      await expect
        .poll(
          () =>
            client!.page.evaluate((expectedIds) => {
              const known = new Set(
                (window.__store?.getState().allWorktrees() ?? []).map((w) => w.id)
              )
              return expectedIds.filter((id) => known.has(id)).length
            }, worktreeIds),
          { timeout: 90_000, message: 'Paired desktop never listed all 200 server workspaces' }
        )
        .toBe(WORKSPACE_COUNT)

      await expect
        .poll(
          async () => ({
            frameDrawn: await isFrameDrawn(client!, unopenedWithTabWs),
            tabs: await client!.page.evaluate(
              (ws) => (window.__store?.getState().tabsByWorktree[ws] ?? []).map((t) => t.id),
              unopenedWithTabWs
            )
          }),
          { timeout: 60_000, message: 'Unopened workspace #199 never received its initial frame' }
        )
        .toEqual({ frameDrawn: true, tabs: [unopenedWebTab] })
      const startupMs = Date.now() - startupStart

      // Open ONLY workspace #0; workspaces #1..#199 remain unopened.
      await openTab(client, visitedWs, visitedWebTab)

      // Create a CLI terminal in unopened workspace #198 and time frame apply to the desktop store.
      const applyStart = Date.now()
      const liveCreated = await host.client.call<{ terminal: { tabId?: string } }>(
        'terminal.create',
        {
          worktree: `id:${unopenedLiveUpdateWs}`,
          focus: false,
          activate: false,
          presentation: 'background'
        }
      )
      const liveWebTab = toWebTerminalSurfaceTabId(liveCreated.result.terminal.tabId!)
      await expect
        .poll(
          () =>
            client!.page.evaluate(
              (ws) => (window.__store?.getState().tabsByWorktree[ws] ?? []).map((t) => t.id),
              unopenedLiveUpdateWs
            ),
          { timeout: 30_000, message: 'Frame apply for unopened workspace #198 timed out' }
        )
        .toContain(liveWebTab)
      const frameApplyMs = Date.now() - applyStart

      // Nothing may have started or mounted in any of the 199 unopened workspaces, and the 197 empty
      // unopened workspaces must stay empty (no auto-seeded default terminal tabs).
      const unopenedIds = worktreeIds.slice(1)
      const emptyUnopenedIds = worktreeIds.slice(1, WORKSPACE_COUNT - 2)
      const unopenedActivity = await client.page.evaluate(
        ({ ids, emptyIds }) => {
          const state = window.__store!.getState()
          const mounted: string[] = []
          const pendingStarts: string[] = []
          const seededEmpty: string[] = []
          for (const ws of ids) {
            for (const tab of state.tabsByWorktree[ws] ?? []) {
              if (window.__paneManagers?.has(tab.id)) {
                mounted.push(`${ws}:${tab.id}`)
              }
              if (tab.id in state.pendingStartupByTabId) {
                pendingStarts.push(`${ws}:${tab.id}`)
              }
            }
          }
          for (const ws of emptyIds) {
            if ((state.tabsByWorktree[ws]?.length ?? 0) > 0) {
              seededEmpty.push(ws)
            }
          }
          return { mounted, pendingStarts, seededEmpty }
        },
        { ids: unopenedIds, emptyIds: emptyUnopenedIds }
      )
      expect(
        unopenedActivity,
        'Unopened workspaces must not mount, start, or seed terminals'
      ).toEqual({
        mounted: [],
        pendingStarts: [],
        seededEmpty: []
      })

      // Server itself must have ONLY the 3 explicitly created terminals (no desktop-triggered spawns).
      const listed = await host.client.call<RuntimeTerminalListResult>('terminal.list', {})
      expect(listed.result.terminals).toHaveLength(3)

      // Keep startup and single-workspace frame apply reasonable at 200 workspaces.
      expect(startupMs, `200-workspace paired startup took ${startupMs}ms`).toBeLessThan(90_000)
      expect(frameApplyMs, `200-workspace frame apply took ${frameApplyMs}ms`).toBeLessThan(10_000)
    } finally {
      await Promise.allSettled([client?.dispose(), host.dispose()])
      rmSync(rootDir, { recursive: true, force: true })
    }
  })
})
