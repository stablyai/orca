// A restored terminal starts at its last known size, not a default, when main restores it with no window at all.
// Warm: the daemon keeps a full-screen-style program running; a windowless main must not resize it.
// Cold: the daemon and its history are gone; the pane's new shell must start at the grid main saved for it.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { _electron as electron, type ElectronApplication } from '@stablyai/playwright-test'
import { test, expect } from './helpers/orca-app'
import { TEST_REPO_PATH_FILE } from './global-setup'
import { attachRepoAndOpenTerminal, createRestartSession } from './helpers/orca-restart'
import {
  cleanupE2EDaemons,
  closeElectronAppForE2E,
  stopServeElectronAppForE2E
} from './helpers/electron-process-shutdown'
import { createElectronHomeIsolation } from './helpers/electron-home-isolation'
import { getOrcaElectronLaunchArgs } from './helpers/electron-launch-args'
import { readServeReadiness } from './helpers/headless-paired-runtime-serve-readiness'
import {
  execInTerminal,
  splitActiveTerminalPane,
  waitForActivePanePtyId,
  waitForActiveTerminalManager,
  waitForPaneCount
} from './helpers/terminal'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { expectServerTookLayoutOwner, LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'
import { readPersistedProfileState } from './helpers/persisted-profile-state'
import { runCompiledOrcaCli } from './helpers/compiled-orca-cli'

type Grid = { cols: number; rows: number }

/** Each line: `<pane key> <rows> <cols>`. */
function readSizes(file: string): { paneKey: string; size: string }[] {
  if (!existsSync(file)) {
    return []
  }
  return readFileSync(file, 'utf8')
    .split('\n')
    .flatMap((line) => {
      const match = /^(\S+) (\d+ \d+)$/.exec(line.trim())
      return match ? [{ paneKey: match[1]!, size: match[2]! }] : []
    })
}

function savedGrids(userDataDir: string, tabId: string): Record<string, Grid> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the saved profile's own schema; a missing field reads as no grids and fails the length check.
  const state = readPersistedProfileState(userDataDir) as {
    workspaceSession?: {
      terminalLayoutsByTabId?: Record<string, { lastGridsByLeafId?: Record<string, Grid> }>
    }
  }
  return state.workspaceSession?.terminalLayoutsByTabId?.[tabId]?.lastGridsByLeafId ?? {}
}

/** Main on this profile with no window: the serve entry restores the profile's panes headless. */
async function launchWindowless(userDataDir: string): Promise<ElectronApplication> {
  const { ELECTRON_RUN_AS_NODE: _unused, ...cleanEnv } = process.env
  void _unused
  const isolation = createElectronHomeIsolation({
    inheritedEnv: cleanEnv,
    launchEnv: { NODE_ENV: 'development', ORCA_E2E_HEADLESS: '1' },
    extraEnv: {},
    userDataDir
  })
  const mainPath = path.join(process.cwd(), 'out', 'main', 'index.js')
  const app = await electron.launch({
    args: [
      ...getOrcaElectronLaunchArgs(mainPath, false),
      '--serve',
      '--serve-json',
      '--serve-port',
      '0',
      '--serve-no-pairing'
    ],
    env: isolation.env
  })
  try {
    await readServeReadiness(app, { requirePairingOffer: false })
    await expectServerTookLayoutOwner(app, isolation.env)
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(0)
  } catch (error) {
    await closeElectronAppForE2E(app)
    throw error
  }
  return app
}

/** Main's two restored terminals once it lists both; `live`: only those it adopted or started. */
async function listedTerminals(userDataDir: string, live: boolean): Promise<string[]> {
  let handles: string[] = []
  await expect
    .poll(
      async () => {
        const run = await runCompiledOrcaCli(userDataDir, ['terminal', 'list', '--json'])
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CLI's documented `terminal list --json` result; the count below checks it.
        const listed = (run.json?.ok ? run.json.result : null) as {
          terminals: { handle: string; connected?: boolean }[]
        } | null
        handles = (listed?.terminals ?? [])
          .filter((terminal) => !live || terminal.connected === true)
          .map((terminal) => terminal.handle)
        return handles.length
      },
      { timeout: 60_000, message: 'Main never listed both restored terminals' }
    )
    .toBe(2)
  return handles
}

test('a restored terminal starts at its last known size before a window attaches', async (// oxlint-disable-next-line no-empty-pattern -- owns every launch
{}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Needs the layout-owner path (ORCA_LAYOUT_OWNER=main)')
  test.skip(process.platform === 'win32', 'Uses stty and a POSIX shell rc file')
  test.setTimeout(300_000)
  const repoPath = readFileSync(TEST_REPO_PATH_FILE, 'utf8').trim()
  test.skip(!repoPath || !existsSync(repoPath), 'no seeded repo')

  const session = createRestartSession(testInfo)
  // The isolated HOME every launch's shells start in.
  const home = path.join(session.userDataDir, 'home')
  const programLog = path.join(home, 'program-sizes.log')
  const shellLog = path.join(home, 'shell-first-sizes.log')
  let app: ElectronApplication | undefined
  try {
    // 1. A split pane runs a program that reports its terminal size five times a second.
    const first = await session.launch()
    app = first.app
    await attachRepoAndOpenTerminal(first.page, repoPath)
    await waitForSessionReady(first.page)
    await waitForActiveWorktree(first.page)
    await waitForActiveTerminalManager(first.page, 30_000)
    await splitActiveTerminalPane(first.page, 'vertical')
    await waitForPaneCount(first.page, 2, 30_000)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: read from the app under test; the saved-grid lookup below checks it.
    const tabId = await first.page.evaluate(() => window.__store!.getState().activeTabId as string)
    const ptyId = await waitForActivePanePtyId(first.page)
    await execInTerminal(
      first.page,
      ptyId,
      `while :; do echo "$ORCA_PANE_KEY $(stty size)" >> '${programLog}'; sleep 0.2; done`
    )
    await expect.poll(() => readSizes(programLog).length, { timeout: 30_000 }).toBeGreaterThan(3)
    const programPane = readSizes(programLog).at(-1)!.paneKey
    const started = readSizes(programLog).at(-1)!.size
    // Main saves a pane's grid when its terminal resizes; resize once so both panes have one.
    await first.app.evaluate(({ BrowserWindow }) => {
      const [win] = BrowserWindow.getAllWindows()
      const [width, height] = win!.getSize()
      win!.setSize(width! - 80, height! - 80)
    })
    await expect
      .poll(() => readSizes(programLog).at(-1)!.size, { timeout: 30_000 })
      .not.toBe(started)
    // Let the resize burst settle before taking the size the pane keeps.
    const settledFrom = readSizes(programLog).length
    await expect
      .poll(() => readSizes(programLog).length, { timeout: 30_000 })
      .toBeGreaterThan(settledFrom + 10)
    const shown = readSizes(programLog).at(-1)!.size
    await session.close(app)
    app = undefined

    const grids = savedGrids(session.userDataDir, tabId)
    expect(Object.keys(grids)).toHaveLength(2)

    // 2. Warm: a windowless main adopts the running program; nothing may resize it.
    const warm = await launchWindowless(session.userDataDir)
    app = warm
    await listedTerminals(session.userDataDir, true)
    const linesAtAdopt = readSizes(programLog).length
    await expect
      .poll(() => readSizes(programLog).length, {
        timeout: 30_000,
        message: 'The program stopped across the restart'
      })
      .toBeGreaterThan(linesAtAdopt + 5)
    const warmSizes = readSizes(programLog)
      .slice(linesAtAdopt)
      .filter((line) => line.paneKey === programPane)
      .map((line) => line.size)
    expect(new Set(warmSizes)).toEqual(new Set([shown]))
    await stopServeElectronAppForE2E(warm)
    app = undefined
    await cleanupE2EDaemons(session.userDataDir)

    // 3. Cold, with no saved history (which carries its own size): only main's saved grid knows each pane's size.
    rmSync(path.join(session.userDataDir, 'terminal-history'), { recursive: true, force: true })
    const rcLine = `echo "$ORCA_PANE_KEY $(stty size)" >> '${shellLog}'\n`
    writeFileSync(path.join(home, '.zshrc'), rcLine)
    // Orca starts Bash as a login shell, which reads only the login files.
    writeFileSync(path.join(home, '.bash_profile'), rcLine)
    const cold = await launchWindowless(session.userDataDir)
    app = cold
    // A client reading each terminal makes main start it, still with no window.
    for (const handle of await listedTerminals(session.userDataDir, false)) {
      await runCompiledOrcaCli(session.userDataDir, ['terminal', 'read', '--terminal', handle])
    }
    await expect
      .poll(() => new Set(readSizes(shellLog).map((line) => line.paneKey)).size, {
        timeout: 30_000,
        message: 'The restored panes never started their shells'
      })
      .toBe(2)
    const firstSizes = Object.fromEntries(
      readSizes(shellLog)
        .toReversed()
        .map((line) => [line.paneKey.split(':')[1], line.size])
    )
    const expected = Object.fromEntries(
      Object.entries(grids).map(([leafId, grid]) => [leafId, `${grid.rows} ${grid.cols}`])
    )
    console.log('[first-size]', JSON.stringify({ shown, expected, firstSizes }))
    expect(firstSizes).toEqual(expected)
  } finally {
    await session.dispose(app)
  }
})
