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

const STUB_DIR = path.join(process.cwd(), 'tests', 'e2e', 'fixtures', 'golden-stub-agent')
const DRAFT = 'DRAFT_FROM_WINDOW_TAB'

declare global {
  // Main-process record of the window's refused fresh spawns, read back by the test.
  var __windowSpawnTabs: string[] | undefined
}

type Launch = { pane: string; cols: number; rows: number }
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
const pane = process.env.ORCA_PANE_KEY
const line = (value) => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(value) + '\\n')
line({ pane, cols: process.stdout.columns, rows: process.stdout.rows })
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
      { id: worktreeId, command: agent, draft: DRAFT }
    )

    const bound: Record<string, { paneKey: string; ptyId: string }> = {}
    for (const tabId of [agentTab!, draftTab]) {
      await expect.poll(() => paneBinding(page, tabId), { timeout: 30_000 }).not.toBeNull()
      bound[tabId] = (await paneBinding(page, tabId))!
      await expect
        .poll(() => launchesOf(log, bound[tabId]!.paneKey).length, { timeout: 30_000 })
        .toBe(1)
    }
    await expect
      .poll(() => readFileSync(input, 'utf8'), { timeout: 30_000 })
      .toContain(`\x1b[200~${DRAFT}\x1b[201~`)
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
