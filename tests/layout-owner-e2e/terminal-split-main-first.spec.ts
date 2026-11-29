// In-tab splits draw from main's frame: quick, refused and interrupted splits leave the window, main and
// main's terminals agreeing, with no pane left without a terminal and no terminal left without a pane.
import path from 'node:path'
import type { Page } from '@stablyai/playwright-test'
import { REQUEST_ACTIVE_TERMINAL_PANE_SPLIT_EVENT } from '../../src/renderer/src/constants/terminal'
import { expect, test } from './helpers/orca-app'
import { attachRepoAndOpenTerminal, createRestartSession } from './helpers/orca-restart'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { waitForActiveTerminalManager, waitForPaneCount } from './helpers/terminal'
import { leafIdsInOrder } from './helpers/workspace-layout-oracle-model'
import { readMainLayout } from './helpers/main-terminal-layout'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'

const SPLIT = REQUEST_ACTIVE_TERMINAL_PANE_SPLIT_EVENT

/** Main's panes, the window's store and its mounted panes for `tabId`, and main's live terminals. */
async function splitState(page: Page, worktreeId: string, tabId: string) {
  const main = (await readMainLayout(page, worktreeId)).find(([id]) => id === tabId)?.[1] ?? []
  const win = await page.evaluate(
    async ({ id, tabId }) => {
      const s = window.__store!.getState()
      const layout = s.terminalLayoutsByTabId[tabId]
      const reply: unknown = await window.api.runtime.call({
        method: 'terminal.list',
        params: { worktree: `id:${id}` }
      })
      const result = reply && typeof reply === 'object' && 'result' in reply ? reply.result : null
      const terminals =
        result && typeof result === 'object' && 'terminals' in result ? result.terminals : null
      return {
        root: layout?.root ?? null,
        bound: Object.keys(layout?.ptyIdsByLeafId ?? {}).length,
        mounted:
          window.__paneManagers
            ?.get(tabId)
            ?.getPanes()
            .map((p) => p.leafId) ?? [],
        starts: Object.keys(s.terminalPaneStartsByPaneKey).length,
        live: (Array.isArray(terminals) ? terminals : []).filter(
          (t) => t?.connected === true && t.tabId === tabId
        ).length
      }
    },
    { id: worktreeId, tabId }
  )
  const drawn = leafIdsInOrder(win.root)
  const state = {
    panes: main.length,
    windowMatchesMain: JSON.stringify(drawn) === JSON.stringify(main),
    // The manager lists panes in mount order, not tree order.
    mountedMatchesWindow:
      JSON.stringify([...win.mounted].sort()) === JSON.stringify([...drawn].sort()),
    bound: win.bound,
    live: win.live,
    starting: win.starts
  }
  const agree = state.windowMatchesMain && state.mountedMatchesWindow
  return agree ? state : { ...state, panesBySide: { main, drawn, mounted: win.mounted } }
}

const settled = (panes: number) => ({
  panes,
  windowMatchesMain: true,
  mountedMatchesWindow: true,
  bound: panes,
  live: panes,
  starting: 0
})

async function openFreshWorkspace(page: Page, repoPath: string) {
  const worktreeId = await attachRepoAndOpenTerminal(page, repoPath)
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await ensureTerminalVisible(page)
  await waitForActiveTerminalManager(page, 30_000)
  await waitForPaneCount(page, 1, 30_000)
  const tabId = await page.evaluate(() => window.__store!.getState().activeTabId!)
  return { worktreeId, tabId }
}

async function split(page: Page, tabId: string, directions: ('vertical' | 'horizontal')[]) {
  await page.evaluate(
    ({ event, tabId, directions }) => {
      for (const direction of directions) {
        window.dispatchEvent(new CustomEvent(event, { detail: { tabId, direction } }))
      }
    },
    { event: SPLIT, tabId, directions }
  )
}

test.describe('in-tab split drawn from main', () => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'switch-on only (ORCA_LAYOUT_OWNER=main)')
  test.setTimeout(120_000)

  test('two splits sent back to back leave three bound panes', async ({
    testRepoPath
  }, testInfo) => {
    const session = createRestartSession(testInfo, { ORCA_LAYOUT_CACHE_ORACLE: '1' })
    const { app, page } = await session.launch()
    try {
      const { worktreeId, tabId } = await openFreshWorkspace(page, testRepoPath)
      await split(page, tabId, ['vertical', 'horizontal'])
      await expect
        .poll(() => splitState(page, worktreeId, tabId), { timeout: 30_000 })
        .toEqual(settled(3))
    } finally {
      await session.dispose(app)
    }
  })

  test('a file opened right after a split is the selected tab', async ({
    testRepoPath
  }, testInfo) => {
    const session = createRestartSession(testInfo, { ORCA_LAYOUT_CACHE_ORACLE: '1' })
    const { app, page } = await session.launch()
    try {
      const { worktreeId, tabId } = await openFreshWorkspace(page, testRepoPath)
      const filePath = path.join(testRepoPath, 'README.md')
      // The split's frame adds a pane; the file opens while the window waits for that pane to paint.
      await page.evaluate(
        async ({ event, tabId, filePath, worktreeId }) => {
          window.dispatchEvent(new CustomEvent(event, { detail: { tabId, direction: 'vertical' } }))
          const manager = window.__paneManagers!.get(tabId)!
          const before = manager.getPanes().length
          while (manager.getPanes().length <= before) {
            await new Promise((resolve) => setTimeout(resolve, 0))
          }
          window.__store!.getState().openFile({
            filePath,
            relativePath: 'README.md',
            worktreeId,
            language: 'markdown',
            mode: 'edit'
          })
        },
        { event: SPLIT, tabId, filePath, worktreeId }
      )
      await expect
        .poll(
          () =>
            page.evaluate(
              ({ worktreeId, filePath }) => {
                const s = window.__store!.getState()
                const file = s.openFiles.find((f) => f.id === s.activeFileId)
                const groupId = s.activeGroupIdByWorktree[worktreeId]
                const group = (s.groupsByWorktree[worktreeId] ?? []).find((g) => g.id === groupId)
                const selected = (s.unifiedTabsByWorktree[worktreeId] ?? []).find(
                  (tab) => tab.id === group?.activeTabId
                )
                return {
                  activeFile: file?.filePath === filePath && s.activeTabType === 'editor',
                  groupSelects:
                    selected?.contentType === 'editor' ? selected.entityId === file?.id : false
                }
              },
              { worktreeId, filePath }
            ),
          { timeout: 15_000 }
        )
        .toEqual({ activeFile: true, groupSelects: true })
    } finally {
      await session.dispose(app)
    }
  })

  test('a split main refuses leaves no pane and no terminal', async ({
    testRepoPath
  }, testInfo) => {
    const session = createRestartSession(testInfo, { ORCA_LAYOUT_CACHE_ORACLE: '1' })
    const { app, page } = await session.launch()
    try {
      const { worktreeId, tabId } = await openFreshWorkspace(page, testRepoPath)
      await split(page, tabId, ['vertical'])
      await expect
        .poll(() => splitState(page, worktreeId, tabId), { timeout: 30_000 })
        .toEqual(settled(2))
      const refusals: string[] = []
      page.on('console', (msg) => {
        if (msg.text().includes('[layout-owner] split refused:')) {
          refusals.push(msg.text())
        }
      })
      // Another client (a phone, the CLI) closes the active pane while the window asks to split it.
      await page.evaluate(
        async ({ event, worktreeId, tabId }) => {
          const leafId = window.__paneManagers!.get(tabId)!.getActivePane()!.leafId
          const listed: unknown = await window.api.runtime.call({
            method: 'terminal.list',
            params: { worktree: `id:${worktreeId}` }
          })
          const result =
            listed && typeof listed === 'object' && 'result' in listed ? listed.result : null
          const terminals: unknown[] =
            result &&
            typeof result === 'object' &&
            'terminals' in result &&
            Array.isArray(result.terminals)
              ? result.terminals
              : []
          const found = terminals.find(
            (t) =>
              t !== null &&
              typeof t === 'object' &&
              'tabId' in t &&
              t.tabId === tabId &&
              'leafId' in t &&
              t.leafId === leafId
          )
          const handle =
            found &&
            typeof found === 'object' &&
            'handle' in found &&
            typeof found.handle === 'string'
              ? found.handle
              : null
          if (!handle) {
            throw new Error('no terminal for the active pane')
          }
          const close = window.api.runtime.call({
            method: 'terminal.close',
            params: { terminal: handle }
          })
          window.dispatchEvent(
            new CustomEvent(event, { detail: { tabId, direction: 'horizontal' } })
          )
          await close
        },
        { event: SPLIT, worktreeId, tabId }
      )
      await expect
        .poll(() => splitState(page, worktreeId, tabId), { timeout: 15_000 })
        .toEqual(settled(1))
      expect(refusals.length).toBeGreaterThan(0)
    } finally {
      await session.dispose(app)
    }
  })

  test('a layout stream drop mid-split recovers to main’s layout', async ({
    testRepoPath
  }, testInfo) => {
    const session = createRestartSession(testInfo, { ORCA_LAYOUT_CACHE_ORACLE: '1' })
    const { app, page } = await session.launch()
    try {
      const { worktreeId, tabId } = await openFreshWorkspace(page, testRepoPath)
      await expect
        .poll(() => page.evaluate(() => typeof window.__endLocalLayoutStreamE2E), {
          timeout: 15_000
        })
        .toBe('function')
      await page.evaluate(
        async ({ event, tabId }) => {
          window.dispatchEvent(new CustomEvent(event, { detail: { tabId, direction: 'vertical' } }))
          await window.__endLocalLayoutStreamE2E!()
        },
        { event: SPLIT, tabId }
      )
      await expect
        .poll(() => splitState(page, worktreeId, tabId), { timeout: 30_000 })
        .toEqual(settled(2))
    } finally {
      await session.dispose(app)
    }
  })

  test('a window reload mid-split recovers to main’s layout', async ({
    testRepoPath
  }, testInfo) => {
    const session = createRestartSession(testInfo, { ORCA_LAYOUT_CACHE_ORACLE: '1' })
    const { app, page } = await session.launch()
    try {
      const { worktreeId, tabId } = await openFreshWorkspace(page, testRepoPath)
      await split(page, tabId, ['vertical'])
      await page.reload()
      await waitForSessionReady(page)
      await page.evaluate((id) => window.__store!.getState().setActiveWorktree(id), worktreeId)
      await waitForActiveTerminalManager(page, 30_000)
      // The reload may land before main took the split: either layout, as long as all agree.
      await expect
        .poll(
          async () => {
            const state = await splitState(page, worktreeId, tabId)
            const agrees = JSON.stringify(state) === JSON.stringify(settled(state.panes))
            return state.panes >= 1 && agrees ? 'settled' : state
          },
          { timeout: 30_000 }
        )
        .toBe('settled')
    } finally {
      await session.dispose(app)
    }
  })
})
