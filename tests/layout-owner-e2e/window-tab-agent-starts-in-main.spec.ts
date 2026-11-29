// An agent tab and a launch-draft tab opened from the window start their terminal through main:
// one agent each and none started by the window, one draft paste, the first size kept, and both
// survive a relaunch.
import { chmodSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import { expect, test } from './helpers/orca-app'
import { attachRepoAndOpenTerminal, createRestartSession } from './helpers/orca-restart'
import { switchToWorktree, waitForSessionReady } from './helpers/store'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'
import { getTerminalContent } from './helpers/terminal-pane-identity'

const STUB_DIR = path.join(process.cwd(), 'tests', 'e2e', 'fixtures', 'golden-stub-agent')
const DRAFT = 'DRAFT_FROM_WINDOW_TAB'
// An embedded frame end and newlines: pasted inert, with CR endings, the frame left whole.
const DRAFT_TAIL = '\nSECOND_LINE\x1b[201~AFTER_FRAME_END'
const PASTED_DRAFT_TAIL = '\rSECOND_LINE\u241b[201~AFTER_FRAME_END'

declare global {
  // Main-process records read back by the test: terminals the window's own spawn started, and
  // the not-pasted notices main sent the window.
  var __windowSpawnTabs: string[] | undefined
  var __draftNotPastedTabs: string[] | undefined
}

type Launch = { pane: string; cols: number; rows: number; argv: string[] }
type Resize = { pane: string; resize: [number, number] }

function writeFakeAgent(dir: string): { agent: string; log: string; input: string } {
  const agent = path.join(dir, 'fake-agent.js')
  const log = path.join(dir, 'launches.jsonl')
  const input = path.join(dir, 'input.log')
  writeFileSync(log, '')
  writeFileSync(input, '')
  // Each start appends its pane and first size; resizes and typed input are logged as they come.
  writeFileSync(
    agent,
    `#!/usr/bin/env node
const fs = require('fs')
// Version probes (OpenCode's model start checks one) get a supported answer and log nothing.
if (process.argv[2] === '--version') {
  process.stdout.write('1.18.30\\n')
  process.exit(0)
}
const pane = process.env.ORCA_PANE_KEY
const line = (value) => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(value) + '\\n')
line({ pane, cols: process.stdout.columns, rows: process.stdout.rows, argv: process.argv.slice(2) })
process.stdout.on('resize', () => line({ pane, resize: [process.stdout.columns, process.stdout.rows] }))
process.stdout.write('\\x1b[?2004hFAKE_AGENT_READY\\r\\n')
process.stdin.setRawMode(true)
process.stdin.on('data', (data) => fs.appendFileSync(${JSON.stringify(input)}, pane + ' ' + data.toString() + '\\n'))
setInterval(() => {}, 1 << 30)
`
  )
  chmodSync(agent, 0o755)
  return { agent, log, input }
}

/** An agent that logs its start and exits at once, so a draft for it can never be pasted. */
function writeExitingAgent(dir: string, log: string): string {
  const agent = path.join(dir, 'exiting-agent.js')
  writeFileSync(
    agent,
    `#!/usr/bin/env node
require('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify({ pane: process.env.ORCA_PANE_KEY, cols: 0, rows: 0, argv: [] }) + '\\n')
`
  )
  chmodSync(agent, 0o755)
  return agent
}

function readLog(log: string): (Launch | Resize)[] {
  return readFileSync(log, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line): Launch | Resize => JSON.parse(line))
}

const launchesOf = (log: string, pane: string): Launch[] =>
  readLog(log).filter((entry): entry is Launch => entry.pane === pane && !('resize' in entry))

/** Records each terminal the window's own pty:spawn starts from here on: only main may start. */
async function recordWindowSpawns(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain }) => {
    type Handler = (event: unknown, args: { tabId?: string; sessionId?: string }) => unknown
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Electron keeps invoke handlers in this private map; the test wraps the registered one.
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers
    const spawn = handlers.get('pty:spawn')!
    const seen: string[] = []
    globalThis.__windowSpawnTabs = seen
    ipcMain.removeHandler('pty:spawn')
    ipcMain.handle('pty:spawn', async (event, args: { tabId?: string; sessionId?: string }) => {
      const result: unknown = await spawn(event, args)
      // A late connect that reaches main's live terminal is an attach; anything else started one.
      const reattached =
        result && typeof result === 'object' && 'isReattach' in result && result.isReattach === true
      if (!args?.sessionId && !reattached) {
        seen.push(args?.tabId ?? '')
      }
      return result
    })
  })
}

async function windowSpawnTabs(app: ElectronApplication): Promise<string[]> {
  return app.evaluate(() => globalThis.__windowSpawnTabs ?? [])
}

async function paneBinding(
  page: Page,
  tabId: string
): Promise<{ paneKey: string; ptyId: string } | null> {
  return page.evaluate((id) => {
    const layout = window.__store!.getState().terminalLayoutsByTabId[id]
    const leafId = layout?.root?.type === 'leaf' ? layout.root.leafId : null
    const ptyId = leafId ? layout?.ptyIdsByLeafId?.[leafId] : undefined
    return leafId && ptyId ? { paneKey: `${id}:${leafId}`, ptyId } : null
  }, tabId)
}

async function newTabIds(page: Page, worktreeId: string, before: string[]): Promise<string[]> {
  return page.evaluate(
    ({ id, known }) =>
      (window.__store!.getState().tabsByWorktree[id] ?? [])
        .map((tab) => tab.id)
        .filter((tabId) => !known.includes(tabId)),
    { id: worktreeId, known: before }
  )
}

async function tabIdsOf(page: Page, worktreeId: string): Promise<string[]> {
  return newTabIds(page, worktreeId, [])
}

test('window agent and draft tabs start once through main and survive a relaunch', async ({
  testRepoPath
}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Main starts window tabs only on the layout-owner path')
  test.skip(process.platform === 'win32', 'Uses a POSIX node script as the agent')
  test.setTimeout(240_000)
  const dir = testInfo.outputPath()
  const { agent, log, input } = writeFakeAgent(dir)
  const session = createRestartSession(testInfo, {
    PATH: [STUB_DIR, process.env.PATH ?? ''].join(path.delimiter)
  })
  let app: ElectronApplication | undefined
  try {
    const first = await session.launch()
    app = first.app
    const { page } = first
    await waitForSessionReady(page)
    const worktreeId = await attachRepoAndOpenTerminal(page, testRepoPath)
    await page.evaluate(
      (command) =>
        window.__store!.getState().updateSettings({
          defaultTuiAgent: 'codex',
          agentCmdOverrides: { codex: command, autohand: command },
          agentDefaultArgs: { codex: '', autohand: '' }
        }),
      agent
    )

    // The workspace's own first terminal lands first, so it is not mistaken for the agent tab.
    await expect.poll(() => tabIdsOf(page, worktreeId), { timeout: 30_000 }).toHaveLength(1)
    const [firstTab] = await tabIdsOf(page, worktreeId)
    await expect.poll(() => paneBinding(page, firstTab!), { timeout: 30_000 }).not.toBeNull()
    await recordWindowSpawns(app)
    // The agent tab, from the tab bar's + menu.
    const beforeAgent = await tabIdsOf(page, worktreeId)
    await page.getByRole('button', { name: 'New tab' }).click({ force: true })
    const codex = page.getByRole('menuitem', { name: /^Codex(?:\s|$)/i }).first()
    await expect(codex).toBeVisible({ timeout: 15_000 })
    await codex.click({ force: true })
    await expect.poll(() => newTabIds(page, worktreeId, beforeAgent)).toHaveLength(1)
    const [agentTab] = await newTabIds(page, worktreeId, beforeAgent)

    // The draft tab, with the startup a workspace's first agent terminal carries.
    const draftTab = await page.evaluate(
      ({ id, command, draft }) => {
        const tab = window.__store!.getState().createTab(id, undefined, undefined, {
          launchAgent: 'autohand',
          pendingStartup: {
            command,
            launchConfig: { agentCommand: command, agentArgs: '', agentEnv: {} },
            launchAgent: 'autohand',
            launchToken: crypto.randomUUID(),
            draftPrompt: draft
          }
        })
        window.__store!.getState().setActiveTab(tab.id)
        return tab.id
      },
      { id: worktreeId, command: agent, draft: DRAFT + DRAFT_TAIL }
    )

    const bound: Record<string, { paneKey: string; ptyId: string }> = {}
    for (const tabId of [agentTab!, draftTab]) {
      await expect.poll(() => paneBinding(page, tabId), { timeout: 30_000 }).not.toBeNull()
      bound[tabId] = (await paneBinding(page, tabId))!
      await expect
        .poll(() => launchesOf(log, bound[tabId]!.paneKey).length, { timeout: 30_000 })
        .toBe(1)
    }
    await expect.poll(() => readFileSync(input, 'utf8'), { timeout: 30_000 }).toContain(DRAFT)
    // Framed as a bracketed paste, which may arrive in more than one read.
    const typed = readFileSync(input, 'utf8')
    expect(typed.indexOf('\x1b[200~')).toBeLessThan(typed.indexOf(DRAFT))
    expect(typed.indexOf('\x1b[201~')).toBeGreaterThan(typed.indexOf(DRAFT))
    expect(typed).toContain(DRAFT + PASTED_DRAFT_TAIL)
    expect(typed).not.toContain('\x1b[201~AFTER_FRAME_END')
    // Long enough for a second start, a second paste or a resize to show.
    await page.waitForTimeout(4_000)
    const pastes = readFileSync(input, 'utf8').split(DRAFT).length - 1
    expect(pastes).toBe(1)
    const started = await windowSpawnTabs(app)
    expect(started.filter((tabId) => tabId === agentTab || tabId === draftTab)).toEqual([])
    for (const tabId of [agentTab!, draftTab]) {
      const { paneKey } = bound[tabId]!
      expect(launchesOf(log, paneKey)).toHaveLength(1)
      // The first size main gave the terminal is the pane's: the agent saw no resize.
      expect(readLog(log).filter((entry) => entry.pane === paneKey && 'resize' in entry)).toEqual(
        []
      )
    }

    // Long enough for the window's debounced save and main's commands to land.
    await page.waitForTimeout(2_000)
    await session.close(app)
    app = undefined

    const second = await session.launch()
    app = second.app
    await waitForSessionReady(second.page)
    await switchToWorktree(second.page, worktreeId)
    for (const tabId of [agentTab!, draftTab]) {
      await second.page.evaluate((id) => window.__store!.getState().setActiveTab(id), tabId)
      await expect
        .poll(() => paneBinding(second.page, tabId), { timeout: 30_000 })
        .toEqual(bound[tabId])
    }
    await second.page.waitForTimeout(3_000)
    for (const tabId of [agentTab!, draftTab]) {
      expect(launchesOf(log, bound[tabId]!.paneKey)).toHaveLength(1)
    }
    expect(readFileSync(input, 'utf8').split(DRAFT).length - 1).toBe(1)
  } finally {
    await session.dispose(app)
    rmSync(dir, { recursive: true, force: true })
  }
})

/** Records each draft-not-pasted notice main sends the window. */
async function recordDraftNotPasted(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    const seen: string[] = []
    globalThis.__draftNotPastedTabs = seen
    for (const window of BrowserWindow.getAllWindows()) {
      const contents = window.webContents
      const send = contents.send.bind(contents)
      contents.send = (channel: string, ...args: unknown[]) => {
        const event = args[0]
        if (
          channel === 'ui:startupDraftNotPasted' &&
          event &&
          typeof event === 'object' &&
          'tabId' in event
        ) {
          seen.push(String(event.tabId))
        }
        send(channel, ...args)
      }
    }
  })
}

/** Main answers this tab's window start with host_not_owned, as for a tab main's layout does not hold. */
async function declineWindowTabStart(
  app: ElectronApplication,
  tabIdPrefix: string,
  delayMs = 0
): Promise<void> {
  await app.evaluate(
    ({ ipcMain }, { prefix, delay }) => {
      type Handler = (event: unknown, args: { method?: string; params?: unknown }) => unknown
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Electron keeps invoke handlers in this private map; the test wraps the registered one.
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
        ._invokeHandlers
      const call = handlers.get('runtime:call')!
      ipcMain.removeHandler('runtime:call')
      ipcMain.handle('runtime:call', async (event, args: { method?: string; params?: unknown }) => {
        const params = args?.params
        if (
          args?.method === 'terminal.create' &&
          params &&
          typeof params === 'object' &&
          'windowTab' in params &&
          'tabId' in params &&
          String(params.tabId).startsWith(prefix)
        ) {
          // Held: the window keeps asking while it lasts.
          await new Promise((resolve) => setTimeout(resolve, delay))
          return {
            id: 'desktop-ipc',
            ok: false,
            error: { code: 'host_not_owned', message: 'host_not_owned' }
          }
        }
        return call(event, args)
      })
    },
    { prefix: tabIdPrefix, delay: delayMs }
  )
}

/** An agent whose version probe is slow: main is still planning its start while the test reloads. */
function writeSlowVersionAgent(dir: string, agent: string): string {
  const slow = path.join(dir, 'slow-version-agent.sh')
  writeFileSync(
    slow,
    `#!/bin/sh
if [ "$1" = "--version" ]; then sleep 3.5; echo 1.18.30; exit 0; fi
exec ${JSON.stringify(agent)} "$@"
`
  )
  chmodSync(slow, 0o755)
  return slow
}

/** Main refuses this window's tab create for tab ids with the prefix. */
async function refuseWindowTabCreate(app: ElectronApplication, tabIdPrefix: string): Promise<void> {
  await app.evaluate(({ ipcMain }, prefix) => {
    type Handler = (event: unknown, args: unknown) => unknown
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Electron keeps invoke handlers in this private map; the test wraps the registered one.
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers
    const call = handlers.get('runtime:call')!
    ipcMain.removeHandler('runtime:call')
    ipcMain.handle('runtime:call', (event, args: unknown) => {
      const command =
        args &&
        typeof args === 'object' &&
        'method' in args &&
        args.method === 'layout.apply' &&
        'params' in args &&
        args.params &&
        typeof args.params === 'object' &&
        'command' in args.params
          ? args.params.command
          : null
      if (
        command &&
        typeof command === 'object' &&
        'type' in command &&
        command.type === 'createTerminalTab' &&
        'tabId' in command &&
        String(command.tabId).startsWith(prefix)
      ) {
        return { id: 'desktop-ipc', ok: true, result: { ok: false, code: 'tab_not_found' } }
      }
      return call(event, args)
    })
  }, tabIdPrefix)
}

type CreateTabOptions = NonNullable<
  Parameters<ReturnType<NonNullable<Window['__store']>['getState']>['createTab']>[3]
>

async function openTab(
  page: Page,
  worktreeId: string,
  options: CreateTabOptions,
  { background = false }: { background?: boolean } = {}
): Promise<string> {
  return page.evaluate(
    ({ id, opts, show }) => {
      const state = window.__store!.getState()
      const tab = state.createTab(id, undefined, undefined, opts)
      if (show) {
        state.setActiveTab(tab.id)
      }
      return tab.id
    },
    { id: worktreeId, opts: options, show: !background }
  )
}

/** Remounts the tab's panes, as render recovery does; each remount bumps its generation. */
async function remountTab(page: Page, tabId: string): Promise<void> {
  await page.evaluate((id) => window.__store!.getState().remountTerminalTabForRecovery(id), tabId)
}

async function tabGeneration(page: Page, worktreeId: string, tabId: string): Promise<number> {
  return page.evaluate(
    ({ worktree, id }) =>
      (window.__store!.getState().tabsByWorktree[worktree] ?? []).find((tab) => tab.id === id)
        ?.generation ?? 0,
    { worktree: worktreeId, id: tabId }
  )
}

async function leafPaneKey(page: Page, tabId: string): Promise<string> {
  return page.evaluate((id) => {
    const root = window.__store!.getState().terminalLayoutsByTabId[id]?.root
    return root?.type === 'leaf' ? `${id}:${root.leafId}` : ''
  }, tabId)
}

test('agent launch, model start, status seed, unpasted draft and give-back go through main', async ({
  testRepoPath
}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Main starts window tabs only on the layout-owner path')
  test.skip(process.platform === 'win32', 'Uses a POSIX node script as the agent')
  test.setTimeout(240_000)
  const dir = testInfo.outputPath()
  const { agent, log } = writeFakeAgent(dir)
  const exiting = writeExitingAgent(dir, log)
  const session = createRestartSession(testInfo, {
    PATH: [STUB_DIR, process.env.PATH ?? ''].join(path.delimiter)
  })
  let app: ElectronApplication | undefined
  try {
    const first = await session.launch()
    app = first.app
    const { page } = first
    await waitForSessionReady(page)
    const worktreeId = await attachRepoAndOpenTerminal(page, testRepoPath)
    await page.evaluate(
      (command) =>
        window.__store!.getState().updateSettings({
          agentCmdOverrides: { codex: command, opencode: command, 'command-code': command },
          agentDefaultArgs: { codex: '', opencode: '', 'command-code': '' }
        }),
      agent
    )
    await expect.poll(() => tabIdsOf(page, worktreeId), { timeout: 30_000 }).toHaveLength(1)
    const [firstTab] = await tabIdsOf(page, worktreeId)
    await expect.poll(() => paneBinding(page, firstTab!), { timeout: 30_000 }).not.toBeNull()
    await recordWindowSpawns(app)
    await recordDraftNotPasted(app)
    const declinedPrefix = 'declined-'
    await declineWindowTabStart(app, declinedPrefix)

    // An agent launch request, as a tab opened through the host's launch writes it.
    const launchTab = await openTab(page, worktreeId, {
      launchAgent: 'codex',
      pendingStartup: {
        command: '',
        launchAgent: 'codex',
        agentLaunch: {
          launch: { agent: 'codex', target: { kind: 'existing', worktree: `id:${worktreeId}` } }
        }
      }
    })
    // The OpenCode model start, which the window's own spawn sent through createAgentSession.
    const modelTab = await openTab(page, worktreeId, {
      launchAgent: 'opencode',
      pendingStartup: { launchAgent: 'opencode', sessionOptions: { model: 'test/fake-model' } }
    })
    // An agent without hooks gets its prompt-start status from the start.
    const statusTab = await openTab(page, worktreeId, {
      launchAgent: 'command-code',
      pendingStartup: {
        command: agent,
        launchConfig: { agentCommand: agent, agentArgs: '', agentEnv: {} },
        launchAgent: 'command-code',
        initialAgentStatus: { agent: 'command-code', prompt: 'STATUS_PROMPT' }
      }
    })
    const mainTabs = [launchTab, modelTab, statusTab]
    const bound: Record<string, { paneKey: string; ptyId: string }> = {}
    for (const tabId of mainTabs) {
      await expect.poll(() => paneBinding(page, tabId), { timeout: 30_000 }).not.toBeNull()
      bound[tabId] = (await paneBinding(page, tabId))!
      await expect
        .poll(() => launchesOf(log, bound[tabId]!.paneKey).length, { timeout: 30_000 })
        .toBe(1)
    }
    expect(launchesOf(log, bound[modelTab]!.paneKey)[0]!.argv.join(' ')).toContain(
      'test/fake-model'
    )
    await page.evaluate((id) => window.__store!.getState().setActiveTab(id), statusTab)
    await expect
      .poll(() =>
        page.evaluate(
          (key) => window.__store!.getState().agentStatusByPaneKey.get(key)?.prompt ?? null,
          bound[statusTab]!.paneKey
        )
      )
      .toBe('STATUS_PROMPT')

    // A launch main refuses (its workspace does not exist): the pane keeps the launch's typed refusal (its notice, not a raw
    // "could not start" toast) and nothing starts.
    const refusedTab = await openTab(page, worktreeId, {
      launchAgent: 'codex',
      pendingStartup: {
        command: '',
        launchAgent: 'codex',
        agentLaunch: {
          launch: { agent: 'codex', target: { kind: 'existing', worktree: 'id:no-such-workspace' } }
        }
      }
    })
    const refusedPane = await page.evaluate((id) => {
      const root = window.__store!.getState().terminalLayoutsByTabId[id]?.root
      return root?.type === 'leaf' ? `${id}:${root.leafId}` : ''
    }, refusedTab)
    await expect
      .poll(
        () =>
          page.evaluate(
            (key) => window.__store!.getState().terminalPaneStartsByPaneKey[key]?.reason ?? null,
            refusedPane
          ),
        { timeout: 30_000 }
      )
      .toContain('agent_launch_pane_refused')
    await expect(page.getByText('The terminal could not start')).toHaveCount(0)
    expect(launchesOf(log, refusedPane)).toHaveLength(0)

    // A draft for an agent that exits before it is ready: main tells the window it was not sent.
    const unpastedTab = await openTab(page, worktreeId, {
      launchAgent: 'autohand',
      pendingStartup: {
        // exec: the terminal ends with the agent, so no shell prompt can take the draft instead.
        command: `exec ${exiting}`,
        launchConfig: { agentCommand: exiting, agentArgs: '', agentEnv: {} },
        launchAgent: 'autohand',
        launchToken: 'unpasted-token',
        draftPrompt: 'NEVER_PASTED'
      }
    })
    await expect
      .poll(() => app!.evaluate(() => globalThis.__draftNotPastedTabs ?? []), { timeout: 60_000 })
      .toContain(unpastedTab)

    // Main declines this tab: the window starts it itself, with its startup, exactly once.
    const declinedTab = await openTab(page, worktreeId, {
      id: `${declinedPrefix}${crypto.randomUUID()}`,
      launchAgent: 'codex',
      pendingStartup: {
        command: agent,
        launchConfig: { agentCommand: agent, agentArgs: '', agentEnv: {} },
        launchAgent: 'codex'
      }
    })
    await expect.poll(() => paneBinding(page, declinedTab), { timeout: 30_000 }).not.toBeNull()
    const declinedPane = (await paneBinding(page, declinedTab))!.paneKey
    await expect.poll(() => launchesOf(log, declinedPane).length, { timeout: 30_000 }).toBe(1)

    await page.waitForTimeout(4_000)
    const started = await windowSpawnTabs(app)
    expect(
      started.filter(
        (tabId) => mainTabs.includes(tabId) || tabId === unpastedTab || tabId === refusedTab
      )
    ).toEqual([])
    expect(started.filter((tabId) => tabId === declinedTab)).toEqual([declinedTab])
    for (const tabId of mainTabs) {
      expect(launchesOf(log, bound[tabId]!.paneKey)).toHaveLength(1)
    }
    expect(launchesOf(log, declinedPane)).toHaveLength(1)
  } finally {
    await session.dispose(app)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a pane main starts never starts again: exit before view, remounts, a slow answer', async ({
  testRepoPath
}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Main starts window tabs only on the layout-owner path')
  test.skip(process.platform === 'win32', 'Uses a POSIX node script as the agent')
  test.setTimeout(240_000)
  const dir = testInfo.outputPath()
  const { agent, log, input } = writeFakeAgent(dir)
  const exiting = writeExitingAgent(dir, log)
  const session = createRestartSession(testInfo, {
    PATH: [STUB_DIR, process.env.PATH ?? ''].join(path.delimiter)
  })
  let app: ElectronApplication | undefined
  try {
    const first = await session.launch()
    app = first.app
    const { page } = first
    await waitForSessionReady(page)
    const worktreeId = await attachRepoAndOpenTerminal(page, testRepoPath)
    await page.evaluate(
      (command) =>
        window.__store!.getState().updateSettings({
          agentCmdOverrides: { codex: command, opencode: command, 'command-code': command },
          agentDefaultArgs: { codex: '', opencode: '', 'command-code': '' }
        }),
      agent
    )
    await expect.poll(() => tabIdsOf(page, worktreeId), { timeout: 30_000 }).toHaveLength(1)
    await recordWindowSpawns(app)
    const slowPrefix = 'slow-declined-'
    await declineWindowTabStart(app, slowPrefix, 3_000)

    // A command that exits before any view attaches: revealing and remounting it runs it again never.
    const exitedTab = await openTab(
      page,
      worktreeId,
      {
        launchAgent: 'autohand',
        pendingStartup: {
          command: `exec ${exiting}`,
          launchConfig: { agentCommand: exiting, agentArgs: '', agentEnv: {} },
          launchAgent: 'autohand'
        }
      },
      { background: true }
    )
    const exitedPane = await leafPaneKey(page, exitedTab)
    await expect.poll(() => launchesOf(log, exitedPane).length, { timeout: 30_000 }).toBe(1)
    await page.waitForTimeout(1_000)
    // Its terminal ended with the command; as the window's own start, the untouched tab stays open.
    await page.evaluate((id) => window.__store!.getState().setActiveTab(id), exitedTab)
    await remountTab(page, exitedTab)

    // OpenCode's model start, remounted while main starts it.
    const modelTab = await openTab(page, worktreeId, {
      launchAgent: 'opencode',
      pendingStartup: { launchAgent: 'opencode', sessionOptions: { model: 'test/fake-model' } }
    })
    await remountTab(page, modelTab)
    const modelPane = await leafPaneKey(page, modelTab)

    // The status a start seeds survives a remount during the start.
    const statusTab = await openTab(page, worktreeId, {
      launchAgent: 'command-code',
      pendingStartup: {
        command: agent,
        launchConfig: { agentCommand: agent, agentArgs: '', agentEnv: {} },
        launchAgent: 'command-code',
        initialAgentStatus: { agent: 'command-code', prompt: 'REMOUNT_STATUS' }
      }
    })
    await remountTab(page, statusTab)
    const statusPane = await leafPaneKey(page, statusTab)

    // A slow decline: remounted while the window is still asking, it still starts once, pastes once.
    const declinedTab = await openTab(page, worktreeId, {
      id: `${slowPrefix}${crypto.randomUUID()}`,
      launchAgent: 'autohand',
      pendingStartup: {
        command: agent,
        launchConfig: { agentCommand: agent, agentArgs: '', agentEnv: {} },
        launchAgent: 'autohand',
        launchToken: 'slow-declined-token',
        draftPrompt: 'SLOW_DECLINED_DRAFT'
      }
    })
    const declinedGeneration = await tabGeneration(page, worktreeId, declinedTab)
    await page.waitForTimeout(500)
    await remountTab(page, declinedTab)
    const declinedPane = await leafPaneKey(page, declinedTab)

    for (const pane of [modelPane, statusPane, declinedPane]) {
      await expect.poll(() => launchesOf(log, pane).length, { timeout: 30_000 }).toBe(1)
    }
    await expect
      .poll(() => readFileSync(input, 'utf8').split('SLOW_DECLINED_DRAFT').length - 1, {
        timeout: 30_000
      })
      .toBe(1)
    await page.evaluate((id) => window.__store!.getState().setActiveTab(id), statusTab)
    await expect
      .poll(() =>
        page.evaluate(
          (key) => window.__store!.getState().agentStatusByPaneKey.get(key)?.prompt ?? null,
          statusPane
        )
      )
      .toBe('REMOUNT_STATUS')

    // Long enough for a second start, a recovery remount loop or a second paste to show.
    await page.waitForTimeout(5_000)
    expect(launchesOf(log, exitedPane)).toHaveLength(1)
    expect(await tabIdsOf(page, worktreeId)).toContain(exitedTab)
    for (const pane of [modelPane, statusPane, declinedPane]) {
      expect(launchesOf(log, pane)).toHaveLength(1)
    }
    expect(readFileSync(input, 'utf8').split('SLOW_DECLINED_DRAFT').length - 1).toBe(1)
    // Only the remount this test made: the decline hands the start back without one.
    expect(await tabGeneration(page, worktreeId, declinedTab)).toBe(declinedGeneration + 1)
    await expect(page.getByText('The terminal could not start')).toHaveCount(0)
    const started = await windowSpawnTabs(app)
    expect(started.filter((tabId) => [exitedTab, modelTab, statusTab].includes(tabId))).toEqual([])
    expect(started.filter((tabId) => tabId === declinedTab)).toEqual([declinedTab])
  } finally {
    await session.dispose(app)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('restart, daemon restart, a refused create and a reload during start each start once, in main', async ({
  testRepoPath
}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Main starts window tabs only on the layout-owner path')
  test.skip(process.platform === 'win32', 'Uses POSIX scripts as the agent')
  test.setTimeout(300_000)
  const dir = testInfo.outputPath()
  const { agent, log } = writeFakeAgent(dir)
  const slowVersion = writeSlowVersionAgent(dir, agent)
  const session = createRestartSession(testInfo, {
    PATH: [STUB_DIR, process.env.PATH ?? ''].join(path.delimiter)
  })
  let app: ElectronApplication | undefined
  try {
    const first = await session.launch()
    app = first.app
    const page = first.page
    await waitForSessionReady(page)
    const worktreeId = await attachRepoAndOpenTerminal(page, testRepoPath)
    await page.evaluate(
      ({ command, slow }) =>
        window.__store!.getState().updateSettings({
          agentCmdOverrides: { codex: command, opencode: slow, 'command-code': command },
          agentDefaultArgs: { codex: '', opencode: '', 'command-code': '' }
        }),
      { command: agent, slow: slowVersion }
    )
    await expect.poll(() => tabIdsOf(page, worktreeId), { timeout: 30_000 }).toHaveLength(1)
    await recordWindowSpawns(app)
    const refusedPrefix = 'refused-'
    await refuseWindowTabCreate(app, refusedPrefix)

    // Restart (an account switch): main stops the terminal and starts the pane again, once.
    const restartTab = await openTab(page, worktreeId, {
      launchAgent: 'codex',
      pendingStartup: {
        command: agent,
        launchConfig: { agentCommand: agent, agentArgs: '', agentEnv: {} },
        launchAgent: 'codex'
      }
    })
    await expect.poll(() => paneBinding(page, restartTab), { timeout: 30_000 }).not.toBeNull()
    const before = (await paneBinding(page, restartTab))!
    await expect.poll(() => launchesOf(log, before.paneKey).length, { timeout: 30_000 }).toBe(1)
    await page.evaluate(
      (ptyId) =>
        window.__store!.setState((state) => ({
          pendingPaneAccountRestarts: { ...state.pendingPaneAccountRestarts, [ptyId]: 'codex' }
        })),
      before.ptyId
    )
    await expect.poll(() => launchesOf(log, before.paneKey).length, { timeout: 30_000 }).toBe(2)
    await expect
      .poll(async () => (await paneBinding(page, restartTab))?.ptyId ?? null, { timeout: 30_000 })
      .not.toBeNull()

    // A create main refuses: the tab closes and nothing starts in it.
    const refusedTab = await openTab(page, worktreeId, {
      id: `${refusedPrefix}${crypto.randomUUID()}`,
      launchAgent: 'codex',
      pendingStartup: {
        command: agent,
        launchConfig: { agentCommand: agent, agentArgs: '', agentEnv: {} },
        launchAgent: 'codex'
      }
    })
    const refusedPane = await leafPaneKey(page, refusedTab)
    await expect
      .poll(() => tabIdsOf(page, worktreeId), { timeout: 30_000 })
      .not.toContain(refusedTab)

    // A status tab, and a model start still planning when the window reloads.
    const statusTab = await openTab(page, worktreeId, {
      launchAgent: 'command-code',
      pendingStartup: {
        command: agent,
        launchConfig: { agentCommand: agent, agentArgs: '', agentEnv: {} },
        launchAgent: 'command-code',
        initialAgentStatus: { agent: 'command-code', prompt: 'RELOAD_STATUS' }
      }
    })
    const statusPane = await leafPaneKey(page, statusTab)
    await expect.poll(() => launchesOf(log, statusPane).length, { timeout: 30_000 }).toBe(1)
    const modelTab = await openTab(page, worktreeId, {
      launchAgent: 'opencode',
      pendingStartup: { launchAgent: 'opencode', sessionOptions: { model: 'test/fake-model' } }
    })
    const modelPane = await leafPaneKey(page, modelTab)
    await page.waitForTimeout(1_500)
    expect(launchesOf(log, modelPane)).toHaveLength(0)
    await page.reload()
    await waitForSessionReady(page)
    await switchToWorktree(page, worktreeId)
    await page.evaluate((id) => window.__store!.getState().setActiveTab(id), modelTab)
    await expect.poll(() => launchesOf(log, modelPane).length, { timeout: 60_000 }).toBe(1)
    expect(launchesOf(log, modelPane)[0]!.argv.join(' ')).toContain('test/fake-model')
    await expect.poll(() => paneBinding(page, modelTab), { timeout: 30_000 }).not.toBeNull()
    // The reloaded window seeds the launch's status from main.
    await page.evaluate((id) => window.__store!.getState().setActiveTab(id), statusTab)
    await expect
      .poll(
        () =>
          page.evaluate(
            (key) => window.__store!.getState().agentStatusByPaneKey.get(key)?.prompt ?? null,
            statusPane
          ),
        { timeout: 30_000 }
      )
      .toBe('RELOAD_STATUS')

    // A daemon restart replaces each terminal: main starts the pane again (its consumed startup
    // does not run twice), and the pane runs a live terminal instead of staying blank.
    await page.evaluate(() => window.api.pty.management.restart())
    await page.evaluate((id) => window.__store!.getState().setActiveTab(id), statusTab)
    await expect
      .poll(
        async () => {
          const ptyId = (await paneBinding(page, statusTab))?.ptyId
          if (ptyId) {
            await page.evaluate(
              (id) => window.api.pty.write(id, 'echo DAEMON_$((40+2))_OK\r', 'driving'),
              ptyId
            )
          }
          return getTerminalContent(page)
        },
        { timeout: 60_000, intervals: [2_000] }
      )
      .toContain('DAEMON_42_OK')

    await page.waitForTimeout(4_000)
    expect(launchesOf(log, modelPane)).toHaveLength(1)
    expect(launchesOf(log, statusPane)).toHaveLength(1)
    expect(launchesOf(log, refusedPane)).toHaveLength(0)
    await expect(page.getByText('The terminal could not start')).toHaveCount(0)
    const started = await windowSpawnTabs(app)
    expect(
      started.filter((tabId) => [restartTab, refusedTab, statusTab, modelTab].includes(tabId))
    ).toEqual([])
  } finally {
    await session.dispose(app)
    rmSync(dir, { recursive: true, force: true })
  }
})
