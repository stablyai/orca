/**
 * Closed-tab reopen on a server workspace goes through the server's main: it records each tab a
 * user closes and `session.tabs.reopenClosed` brings them back newest first, where they were, with
 * their name and color, a terminal as a fresh shell in its old folder.
 *
 * Run (switch-on: ORCA_LAYOUT_OWNER=main ORCA_SERVER_LAYOUT_OWNER=main in the env):
 *   pnpm exec playwright test tests/layout-owner-e2e/headless-serve-closed-tab-reopen.spec.ts \
 *     --config tests/layout-owner-playwright.config.ts --project electron-headless --workers=1
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import type { Page } from '@stablyai/playwright-test'
import { createServer, type Server } from 'node:http'
import path from 'node:path'
import type { PublishedWorkspaceLayout } from '../../src/shared/workspace-layout/published-layout/workspace-layout-published'
import { HOST_TERMINAL_SURFACE_SEPARATOR } from '../../src/shared/workspace-layout/terminal-surface-id'
import type { RuntimeMobileSessionTabsResult } from '../../src/shared/remote-runtime/session-graph/runtime-session-contracts'
import { expect, test } from './helpers/orca-app'
import { readServerLayout } from './helpers/paired-desktop-server-layout'
import {
  launchHeadlessPairedRuntimeHost,
  type HeadlessPairedRuntimeHost
} from './helpers/headless-paired-runtime-host'
import { pairMobileClient } from './helpers/paired-mobile-client'
import {
  launchPairedElectronClient,
  type PairedElectronClient
} from './helpers/paired-electron-client'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'

type Call = <T>(method: string, params?: unknown) => Promise<T>

async function startPageServer(): Promise<{ server: Server; origin: string }> {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end('<html><head><title>reopen</title></head><body>reopen</body></html>')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('the page server has no port')
  }
  return { server, origin: `http://127.0.0.1:${address.port}` }
}

async function addFolderWorkspace(host: HeadlessPairedRuntimeHost, repoPath: string) {
  const added = await host.client.call<{ repo: { id: string } }>('repo.add', {
    path: repoPath,
    kind: 'folder'
  })
  let worktreeId = ''
  await expect
    .poll(
      async () => {
        const listed = await host.client.call<{ worktrees: { id: string }[] }>('worktree.list', {
          repo: `id:${added.result.repo.id}`
        })
        worktreeId = listed.result.worktrees[0]?.id ?? ''
        return worktreeId
      },
      { timeout: 30_000, message: 'Serve host never listed its folder workspace' }
    )
    .not.toBe('')
  return worktreeId
}

/** One line per tab of the first group, enough to tell a reopened tab from any other. */
function describeTabs(layout: PublishedWorkspaceLayout | null): string[] | null {
  const group = layout?.groups[0]
  if (!layout || !group) {
    return null
  }
  return group.tabIds.map((id) => {
    const tab = layout.tabs.find((entry) => entry.id === id)
    if (!tab) {
      return `missing:${id}`
    }
    const name = [tab.customTitle ?? '', tab.color ?? ''].join('|')
    if (tab.kind === 'terminal') {
      return `terminal:${tab.terminal?.startupCwd ?? ''}:${name}`
    }
    if (tab.kind === 'editor') {
      return `editor:${path.basename(decodeURIComponent(tab.entityId))}`
    }
    return `${tab.kind}:${name}`
  })
}

/** The phone's own view of its first group: one line per tab, from session.tabs.list. */
async function describePhoneTabs(call: Call, worktree: string): Promise<string[] | null> {
  const listed = await call<RuntimeMobileSessionTabsResult>('session.tabs.list', { worktree })
  const group = listed.tabGroups?.[0]
  if (!group) {
    return null
  }
  return group.tabOrder.map((id) => {
    const row = listed.tabs.find(
      (tab) =>
        tab.id === id ||
        (tab.type === 'terminal' && tab.parentTabId === id) ||
        (tab.type === 'browser' && tab.browserWorkspaceId === id)
    )
    if (!row) {
      return `missing:${id}`
    }
    if (row.type === 'terminal') {
      // The folder only for the named terminal: an unnamed one's row may report it a beat late.
      const folder = row.customTitle ? `${path.basename(row.startupCwd ?? '')}:` : ''
      return `terminal:${folder}${row.customTitle ?? ''}|${row.color ?? ''}`
    }
    if (row.type === 'browser') {
      return `browser:${row.url}`
    }
    return 'filePath' in row ? `${row.type}:${path.basename(String(row.filePath))}` : row.type
  })
}

async function waitForPhoneTabs(
  call: Call,
  worktree: string,
  expected: string[],
  message: string
): Promise<void> {
  await expect
    .poll(() => describePhoneTabs(call, worktree), { timeout: 30_000, message })
    .toEqual(expected)
}

/** The desktop's own browser tabs in the workspace, by the url of their shown page. */
function ownBrowserUrls(page: Page, worktreeId: string): Promise<string[]> {
  return page.evaluate((id) => {
    const state = window.__store!.getState()
    return (state.browserTabsByWorktree[id] ?? []).map((tab) => {
      const pages = state.browserPagesByWorkspace[tab.id] ?? []
      return (pages.find((entry) => entry.id === tab.activePageId) ?? pages[0])?.url ?? tab.url
    })
  }, worktreeId)
}

/** A tab's row id as the phone names it: a terminal's tab, a browser's workspace, an editor's row. */
async function rowIdOf(call: Call, worktree: string, layoutTabKind: string): Promise<string> {
  const listed = await call<RuntimeMobileSessionTabsResult>('session.tabs.list', { worktree })
  const row = listed.tabs.find((tab) =>
    layoutTabKind === 'terminal'
      ? tab.type === 'terminal'
      : layoutTabKind === 'browser'
        ? tab.type === 'browser'
        : tab.type !== 'terminal' && tab.type !== 'browser'
  )
  if (!row) {
    throw new Error(`no ${layoutTabKind} row`)
  }
  return row.type === 'terminal'
    ? row.parentTabId
    : row.type === 'browser'
      ? row.browserWorkspaceId
      : row.id
}

async function waitForTabs(
  host: HeadlessPairedRuntimeHost,
  worktreeId: string,
  expected: string[] | null,
  message: string
): Promise<void> {
  await expect
    .poll(async () => describeTabs(await readServerLayout(host, worktreeId)), {
      timeout: 30_000,
      message
    })
    .toEqual(expected)
}

/** Shows the server workspace in the desktop, drawn from its frames, once it has `tabCount` tabs. */
async function showServerWorkspace(
  { page, environmentId }: PairedElectronClient,
  worktreeId: string,
  tabCount: number
): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          ({ environmentId, worktreeId }) => {
            const state = window.__store?.getState()
            if (!state?.allWorktrees().some((worktree) => worktree.id === worktreeId)) {
              return 'unlisted'
            }
            if (state.activeWorktreeId !== worktreeId) {
              state.setActiveView('terminal')
              state.setActiveWorktree(worktreeId, `runtime:${environmentId}`)
            }
            if (!window.__isFrameDrawnServerWorkspaceE2E?.(environmentId, worktreeId)) {
              return 'not frame-drawn'
            }
            return (state.unifiedTabsByWorktree[worktreeId] ?? []).length
          },
          { environmentId, worktreeId }
        ),
      { timeout: 90_000, message: 'The desktop never drew the server workspace from frames' }
    )
    .toBe(tabCount)
}

const REOPEN_SHORTCUT = process.platform === 'darwin' ? 'Meta+Shift+T' : 'Control+Shift+T'

/** Presses reopen in the focused terminal, as a user's shortcut lands. */
async function pressReopen(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.tagName ?? null), {
      timeout: 30_000,
      message: 'The desktop never focused a terminal'
    })
    .toBe('TEXTAREA')
  await page.keyboard.press(REOPEN_SHORTCUT)
}

test.describe('closed-tab reopen on a server workspace', () => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Needs the layout-owner path (ORCA_LAYOUT_OWNER=main)')

  test('a phone reopens a closed terminal, editor and browser tab, newest first, where each was', async ({
    testRepoPath
  }) => {
    test.setTimeout(300_000)
    const { server, origin } = await startPageServer()
    const host = await launchHeadlessPairedRuntimeHost({ pairingScope: 'mobile' })
    const phone = pairMobileClient(host.offer)
    try {
      const worktreeId = await addFolderWorkspace(host, testRepoPath)
      const worktree = `id:${worktreeId}`
      const cwd = path.join(testRepoPath, 'reopen-cwd')
      mkdirSync(cwd, { recursive: true })
      writeFileSync(path.join(testRepoPath, 'reopen-probe.txt'), 'reopen\n')

      const terminal = await phone.call<{ tab: { id: string } }>('session.tabs.createTerminal', {
        worktree,
        cwd,
        activate: false,
        select: false,
        navigation: 'caller'
      })
      const terminalTabId = terminal.tab.id.split(HOST_TERMINAL_SURFACE_SEPARATOR)[0]!
      // Names and colors are the desktop's and the CLI's to set; the phone only reads them.
      await host.client.call('session.tabs.setTabProps', {
        worktree,
        tabId: terminalTabId,
        color: 'red',
        customTitle: 'reopen-probe'
      })
      await host.client.call('files.open', { worktree, relativePath: 'reopen-probe.txt' })
      await host.client.call('browser.tabCreate', { worktree, url: `${origin}/reopen` })
      await phone.call('session.tabs.createTerminal', {
        worktree,
        activate: false,
        select: false,
        navigation: 'caller'
      })

      // Wait for the page's URL and the named terminal's folder too: rows can report them a beat late.
      await expect
        .poll(() => describePhoneTabs(phone.call, worktree), {
          timeout: 30_000,
          message: 'The phone never listed the four tabs as made'
        })
        .toEqual([
          'terminal:reopen-cwd:reopen-probe|red',
          'file:reopen-probe.txt',
          `browser:${origin}/reopen`,
          'terminal:|'
        ])

      // Close terminal, editor and browser in turn; each close's "before" is what its reopen restores.
      const shownBeforeClose: string[][] = []
      for (const kind of ['terminal', 'editor', 'browser']) {
        const shown = (await describePhoneTabs(phone.call, worktree)) ?? []
        shownBeforeClose.push(shown)
        await phone.call('session.tabs.close', {
          worktree,
          tabId: await rowIdOf(phone.call, worktree, kind),
          reason: 'user'
        })
        await waitForPhoneTabs(phone.call, worktree, shown.slice(1), `The ${kind} tab never closed`)
      }

      for (const [index, kind] of ['browser', 'editor', 'terminal'].entries()) {
        const reopened = await phone.call<{ reopened: boolean; tabId?: string }>(
          'session.tabs.reopenClosed',
          { worktree }
        )
        expect(reopened.reopened, `the ${kind} tab was not reopened`).toBe(true)
        await waitForPhoneTabs(
          phone.call,
          worktree,
          shownBeforeClose[2 - index]!,
          `The reopened ${kind} tab is not where it was, or lost its name or color`
        )
        // The phone that asked shows the reopened tab.
        await expect
          .poll(
            async () => {
              const listed = await phone.call<RuntimeMobileSessionTabsResult>('session.tabs.list', {
                worktree
              })
              const active = listed.tabs.find((tab) => tab.id === listed.activeTabId)
              return active?.type === 'terminal'
                ? active.parentTabId
                : active?.type === 'browser'
                  ? active.browserWorkspaceId
                  : active?.id
            },
            { timeout: 15_000, message: `The phone did not show the reopened ${kind} tab` }
          )
          .toBe(reopened.tabId)
      }
      await expect(
        phone.call<{ reopened: boolean }>('session.tabs.reopenClosed', { worktree })
      ).resolves.toEqual(expect.objectContaining({ reopened: false }))
    } finally {
      phone.dispose()
      await host.dispose()
      server.close()
    }
  })

  test('a paired desktop’s Cmd/Ctrl+Shift+T reopens, newest first, a server terminal, a server editor and its own browser tab; no other client takes the tab', async ({
    testRepoPath
  }, testInfo) => {
    test.setTimeout(300_000)
    const { server, origin } = await startPageServer()
    const host = await launchHeadlessPairedRuntimeHost()
    let client: PairedElectronClient | null = null
    try {
      const worktreeId = await addFolderWorkspace(host, testRepoPath)
      const worktree = `id:${worktreeId}`
      const created = await host.client.call<{ tab: { id: string } }>(
        'session.tabs.createTerminal',
        { worktree, activate: false, select: false, navigation: 'caller' }
      )
      const closingTabId = created.result.tab.id.split(HOST_TERMINAL_SURFACE_SEPARATOR)[0]!
      await host.client.call('session.tabs.setTabProps', {
        worktree,
        tabId: closingTabId,
        customTitle: 'desktop-reopen-probe'
      })
      await host.client.call('session.tabs.createTerminal', {
        worktree,
        activate: false,
        select: false,
        navigation: 'caller'
      })
      let before: string[] = []
      await expect
        .poll(async () => (before = describeTabs(await readServerLayout(host, worktreeId)) ?? []))
        .toHaveLength(2)
      expect(before[0]).toMatch(/:desktop-reopen-probe\|$/)

      client = await launchPairedElectronClient(host.offer, testInfo, 'server-closed-tab-reopen')
      const { page } = client
      // Show the server workspace, drawn from its frames, with both terminals.
      await showServerWorkspace(client, worktreeId, 2)

      // The desktop's own browser tab (its page runs in this desktop's webview), closed first.
      const ownUrl = `${origin}/own`
      const ownTabId = await page.evaluate(
        ({ worktreeId, url }) =>
          window.__store!.getState().createBrowserTab(worktreeId, url, {
            browserRuntimeEnvironmentId: null,
            title: 'own'
          }).id,
        { worktreeId, url: ownUrl }
      )
      await expect
        .poll(() => ownBrowserUrls(page, worktreeId), { timeout: 30_000 })
        .toEqual([ownUrl])
      await page.evaluate((id) => window.__store!.getState().closeBrowserTab(id), ownTabId)
      await expect.poll(() => ownBrowserUrls(page, worktreeId), { timeout: 30_000 }).toEqual([])
      // The CLI is not that desktop: it skips the desktop's tab, which stays for the desktop.
      const cliReopen = await host.client.call<{ reopened: unknown }>('session.tabs.reopenClosed', {
        worktree
      })
      expect(cliReopen.result.reopened).toBe(false)

      // A server editor tab the desktop closes, as its tab's close button does.
      writeFileSync(path.join(testRepoPath, 'desktop-reopen.txt'), 'desktop\n')
      await host.client.call('files.open', { worktree, relativePath: 'desktop-reopen.txt' })
      const withEditor = [...before, 'editor:desktop-reopen.txt']
      await waitForTabs(host, worktreeId, withEditor, 'The server never opened the editor')
      await expect
        .poll(
          () =>
            page.evaluate(
              (id) =>
                (window.__store!.getState().unifiedTabsByWorktree[id] ?? []).some(
                  (tab) => tab.contentType === 'editor'
                ),
              worktreeId
            ),
          { timeout: 30_000, message: 'The desktop never drew the server editor' }
        )
        .toBe(true)
      await page.evaluate((id) => {
        const state = window.__store!.getState()
        const tab = (state.unifiedTabsByWorktree[id] ?? []).find(
          (entry) => entry.contentType === 'editor'
        )
        if (!tab) {
          throw new Error('the desktop does not show the editor')
        }
        state.closeUnifiedTab(tab.id)
      }, worktreeId)
      await waitForTabs(
        host,
        worktreeId,
        before,
        'The desktop editor close never reached the server'
      )

      // Then the desktop closes the named terminal, as its tab's close button does.
      await page.evaluate(
        ({ worktreeId }) => {
          const state = window.__store!.getState()
          const tab = (state.unifiedTabsByWorktree[worktreeId] ?? []).find(
            (entry) => entry.customLabel === 'desktop-reopen-probe'
          )
          if (!tab) {
            throw new Error('the desktop does not show the named terminal')
          }
          state.closeTab(tab.entityId)
        },
        { worktreeId }
      )
      await waitForTabs(
        host,
        worktreeId,
        before.slice(1),
        'The desktop close never reached the server'
      )

      // The shortcut goes to the focused terminal, as a user's does.
      await expect
        .poll(() => page.evaluate(() => document.activeElement?.tagName ?? null), {
          timeout: 30_000,
          message: 'The desktop never focused the remaining terminal'
        })
        .toBe('TEXTAREA')
      await page.keyboard.press(REOPEN_SHORTCUT)
      await waitForTabs(
        host,
        worktreeId,
        before,
        'Cmd/Ctrl+Shift+T did not reopen the server terminal'
      )
      await expect
        .poll(
          () =>
            page.evaluate((id) => {
              const state = window.__store!.getState()
              const tab = (state.unifiedTabsByWorktree[id] ?? []).find(
                (entry) => entry.customLabel === 'desktop-reopen-probe'
              )
              return tab
                ? state.activeTabIdByWorktree?.[id] === tab.id || state.activeTabId === tab.entityId
                : null
            }, worktreeId),
          { timeout: 30_000, message: 'The desktop never showed the reopened terminal' }
        )
        .toBe(true)

      // The next press reopens the editor the desktop closed, where it was.
      await page.keyboard.press(REOPEN_SHORTCUT)
      await waitForTabs(
        host,
        worktreeId,
        withEditor,
        'Cmd/Ctrl+Shift+T did not reopen the server editor'
      )

      // The next press reopens the desktop's own tab, here, with its page.
      await page.keyboard.press(REOPEN_SHORTCUT)
      await expect
        .poll(() => ownBrowserUrls(page, worktreeId), {
          timeout: 30_000,
          message: 'Cmd/Ctrl+Shift+T did not reopen the desktop’s own browser tab'
        })
        .toEqual([ownUrl])
      // The server records it as this desktop's tab again, after the terminals, where it was.
      await waitForTabs(
        host,
        worktreeId,
        [...before, 'browser:|', 'editor:desktop-reopen.txt'],
        'The server never recorded the reopened desktop tab where it was'
      )
      // Nothing is left: another press reopens nothing twice.
      await page.keyboard.press(REOPEN_SHORTCUT)
      await page.waitForTimeout(3_000)
      expect(await ownBrowserUrls(page, worktreeId)).toEqual([ownUrl])
    } finally {
      await client?.dispose()
      await host.dispose()
      server.close()
    }
  })

  test('a paired desktop reopens its own browser tab after a relaunch, with its color', async ({
    testRepoPath
  }, testInfo) => {
    test.setTimeout(300_000)
    const { server, origin } = await startPageServer()
    const host = await launchHeadlessPairedRuntimeHost()
    let client: PairedElectronClient | null = null
    try {
      const worktreeId = await addFolderWorkspace(host, testRepoPath)
      const worktree = `id:${worktreeId}`
      await host.client.call('session.tabs.createTerminal', {
        worktree,
        activate: false,
        select: false,
        navigation: 'caller'
      })
      let before: string[] = []
      await expect
        .poll(async () => (before = describeTabs(await readServerLayout(host, worktreeId)) ?? []))
        .toHaveLength(1)

      client = await launchPairedElectronClient(host.offer, testInfo, 'server-own-tab-relaunch')
      await showServerWorkspace(client, worktreeId, 1)
      const ownUrl = `${origin}/own-relaunch`
      const ownTabId = await client.page.evaluate(
        ({ worktreeId, url }) =>
          window.__store!.getState().createBrowserTab(worktreeId, url, {
            browserRuntimeEnvironmentId: null,
            title: 'own'
          }).id,
        { worktreeId, url: ownUrl }
      )
      await waitForTabs(
        host,
        worktreeId,
        [...before, 'browser:|'],
        'The server never recorded the desktop’s own tab'
      )
      const layout = await readServerLayout(host, worktreeId)
      const serverTabId = layout?.tabs.find((tab) => tab.kind === 'browser')?.id ?? ''
      await host.client.call('session.tabs.setTabProps', {
        worktree,
        tabId: serverTabId,
        color: 'blue'
      })
      const colored = [...before, 'browser:|blue']
      await waitForTabs(host, worktreeId, colored, 'The server never colored the desktop’s own tab')
      await client.page.evaluate((id) => window.__store!.getState().closeBrowserTab(id), ownTabId)
      await waitForTabs(host, worktreeId, before, 'The desktop close never reached the server')

      // The relaunched window's own closed list is empty: only the server still has the tab.
      const { userDataDir } = client
      await client.quitPreservingProfile()
      client = null
      client = await launchPairedElectronClient(host.offer, testInfo, 'server-own-tab-relaunch', {
        reuseUserDataDir: userDataDir
      })
      await showServerWorkspace(client, worktreeId, 1)
      await pressReopen(client.page)
      await expect
        .poll(() => ownBrowserUrls(client!.page, worktreeId), {
          timeout: 30_000,
          message: 'Cmd/Ctrl+Shift+T did not reopen the desktop’s own tab after a relaunch'
        })
        .toEqual([ownUrl])
      // Its color holds in the server's layout, which every frame draws from.
      await waitForTabs(host, worktreeId, colored, 'The reopened tab lost its color')
      await client.page.waitForTimeout(3_000)
      expect(describeTabs(await readServerLayout(host, worktreeId))).toEqual(colored)
    } finally {
      await client?.dispose()
      await host.dispose()
      server.close()
    }
  })
})
