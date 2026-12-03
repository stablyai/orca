// Shared fake agents, IPC probes, and store queries for main-owned window-tab start E2E specs.
import { chmodSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { ElectronApplication, Page } from '@stablyai/playwright-test'

export const GOLDEN_STUB_DIR = path.join(
  process.cwd(),
  'tests',
  'e2e',
  'fixtures',
  'golden-stub-agent'
)

declare global {
  var __windowSpawnTabs586: string[] | undefined
  var __terminalCreateTabs586: string[] | undefined
  var __createAgentSessionCount586: number | undefined
}

export type RecordedLaunch = {
  pane: string
  pid: number
  cols: number
  rows: number
  argv: string[]
}

export function writeFakeAgent(dir: string): { agent: string; log: string; input: string } {
  const agent = path.join(dir, 'fake-agent.js')
  const log = path.join(dir, 'launches.jsonl')
  const input = path.join(dir, 'input.log')
  writeFileSync(log, '')
  writeFileSync(input, '')
  writeFileSync(
    agent,
    `#!/usr/bin/env node
const fs = require('fs')
if (process.argv[2] === '--version') {
  process.stdout.write('1.18.30\\n')
  process.exit(0)
}
const pane = process.env.ORCA_PANE_KEY
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({
  pane,
  pid: process.pid,
  cols: process.stdout.columns,
  rows: process.stdout.rows,
  argv: process.argv.slice(2)
}) + '\\n')
process.stdout.write('\\x1b[?2004hFAKE_AGENT_READY\\r\\n')
process.stdin.setRawMode(true)
process.stdin.on('data', (data) => fs.appendFileSync(${JSON.stringify(input)}, pane + ' ' + data.toString() + '\\n'))
setInterval(() => {}, 1 << 30)
`
  )
  chmodSync(agent, 0o755)
  return { agent, log, input }
}

export function writeExitingAgent(dir: string, log: string): string {
  const agent = path.join(dir, 'exiting-agent.js')
  writeFileSync(
    agent,
    `#!/usr/bin/env node
require('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify({
  pane: process.env.ORCA_PANE_KEY,
  pid: process.pid,
  cols: 0,
  rows: 0,
  argv: process.argv.slice(2)
}) + '\\n')
`
  )
  chmodSync(agent, 0o755)
  return agent
}

export function writeSlowVersionAgent(dir: string, agent: string, sleepSeconds = 3.5): string {
  const slow = path.join(dir, 'slow-version-agent.sh')
  writeFileSync(
    slow,
    `#!/bin/sh
if [ "$1" = "--version" ]; then sleep ${sleepSeconds}; echo 1.18.30; exit 0; fi
exec ${JSON.stringify(agent)} "$@"
`
  )
  chmodSync(slow, 0o755)
  return slow
}

/** Logs launch immediately, then delays readiness so a reload right after start races draft paste. */
export function writeSlowReadyAgent(
  dir: string,
  log: string,
  input: string,
  readyDelayMs = 2_000
): string {
  const agent = path.join(dir, 'slow-ready-agent.js')
  writeFileSync(
    agent,
    `#!/usr/bin/env node
const fs = require('fs')
const pane = process.env.ORCA_PANE_KEY
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({
  pane,
  pid: process.pid,
  cols: process.stdout.columns,
  rows: process.stdout.rows,
  argv: process.argv.slice(2)
}) + '\\n')
process.stdin.setRawMode(true)
process.stdin.on('data', (data) => fs.appendFileSync(${JSON.stringify(input)}, pane + ' ' + data.toString() + '\\n'))
setTimeout(() => process.stdout.write('\\x1b[?2004hFAKE_AGENT_READY\\r\\n'), ${readyDelayMs})
setInterval(() => {}, 1 << 30)
`
  )
  chmodSync(agent, 0o755)
  return agent
}

export function readLaunches(log: string, pane: string): RecordedLaunch[] {
  return readFileSync(log, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line): RecordedLaunch => JSON.parse(line))
    .filter((entry) => entry.pane === pane)
}

export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM'
  }
}

export async function installSpawnSpy(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain }) => {
    type Handler = (event: unknown, args: unknown) => unknown
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Electron keeps invoke handlers in this private map; the test wraps them.
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers
    const spawn = handlers.get('pty:spawn')!
    const call = handlers.get('runtime:call')!
    const windowSpawns: string[] = []
    const terminalCreates: string[] = []
    globalThis.__windowSpawnTabs586 = windowSpawns
    globalThis.__terminalCreateTabs586 = terminalCreates
    globalThis.__createAgentSessionCount586 = 0
    ipcMain.removeHandler('pty:spawn')
    ipcMain.handle('pty:spawn', async (event, args: { tabId?: string; sessionId?: string }) => {
      const result: unknown = await spawn(event, args)
      const reattached =
        result && typeof result === 'object' && 'isReattach' in result && result.isReattach === true
      if (!args?.sessionId && !reattached) {
        windowSpawns.push(args?.tabId ?? '')
      }
      return result
    })
    ipcMain.removeHandler('runtime:call')
    ipcMain.handle('runtime:call', async (event, args: unknown) => {
      if (args && typeof args === 'object' && 'method' in args) {
        const params = 'params' in args ? args.params : null
        if (
          args.method === 'terminal.create' &&
          params &&
          typeof params === 'object' &&
          'tabId' in params
        ) {
          terminalCreates.push(String(params.tabId))
        }
        if (args.method === 'terminal.createAgentSession') {
          globalThis.__createAgentSessionCount586 =
            (globalThis.__createAgentSessionCount586 ?? 0) + 1
        }
      }
      return call(event, args)
    })
  })
}

/** Main refuses the window's one-call tab create for tab ids with the prefix: nothing is written or started. */
export async function refuseWindowTabCreate(
  app: ElectronApplication,
  tabIdPrefix: string
): Promise<void> {
  await app.evaluate(({ ipcMain }, prefix) => {
    type Handler = (event: unknown, args: { method?: string; params?: unknown }) => unknown
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Electron keeps invoke handlers in this private map; the test wraps them.
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers
    const call = handlers.get('runtime:call')!
    ipcMain.removeHandler('runtime:call')
    ipcMain.handle('runtime:call', (event, args: { method?: string; params?: unknown }) => {
      const params = args?.params
      if (
        args?.method === 'terminal.create' &&
        params &&
        typeof params === 'object' &&
        'windowTab' in params &&
        'tabId' in params &&
        String(params.tabId).startsWith(prefix)
      ) {
        return { id: 'desktop-ipc', ok: true, result: { refused: 'tab_not_found' } }
      }
      return call(event, args)
    })
  }, tabIdPrefix)
}

export async function delayWindowTabTerminalCreate(
  app: ElectronApplication,
  tabIdPrefix: string,
  delayMs: number,
  options?: { writeTabFirst?: boolean }
): Promise<void> {
  await app.evaluate(
    ({ ipcMain }, { prefix, delay, writeTabFirst }) => {
      type Handler = (event: unknown, args: unknown) => unknown
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Electron keeps invoke handlers in this private map; the test wraps them.
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
        ._invokeHandlers
      const call = handlers.get('runtime:call')!
      ipcMain.removeHandler('runtime:call')
      ipcMain.handle('runtime:call', async (event, args: unknown) => {
        const params = args && typeof args === 'object' && 'params' in args ? args.params : null
        if (
          args &&
          typeof args === 'object' &&
          'method' in args &&
          args.method === 'terminal.create' &&
          params &&
          typeof params === 'object' &&
          'windowTab' in params &&
          'tabId' in params &&
          String(params.tabId).startsWith(prefix)
        ) {
          if (writeTabFirst && 'windowTabCreate' in params && params.windowTabCreate) {
            const startParams = Object.fromEntries(
              Object.entries(params).filter(([key]) => key !== 'windowTabCreate')
            )
            await call(event, {
              method: 'layout.apply',
              params: { command: params.windowTabCreate }
            })
            await new Promise((resolve) => setTimeout(resolve, delay))
            return call(event, { ...args, params: startParams })
          }
          await new Promise((resolve) => setTimeout(resolve, delay))
        }
        return call(event, args)
      })
    },
    { prefix: tabIdPrefix, delay: delayMs, writeTabFirst: options?.writeTabFirst === true }
  )
}

export type CreateTabOptions = NonNullable<
  Parameters<ReturnType<NonNullable<Window['__store']>['getState']>['createTab']>[3]
>

export async function openTab(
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

export async function paneBinding(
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

export async function leafPaneKey(page: Page, tabId: string): Promise<string> {
  return page.evaluate((id) => {
    const root = window.__store!.getState().terminalLayoutsByTabId[id]?.root
    return root?.type === 'leaf' ? `${id}:${root.leafId}` : ''
  }, tabId)
}

export async function tabIdsOf(page: Page, worktreeId: string): Promise<string[]> {
  return page.evaluate(
    (id) => (window.__store!.getState().tabsByWorktree[id] ?? []).map((tab) => tab.id),
    worktreeId
  )
}
