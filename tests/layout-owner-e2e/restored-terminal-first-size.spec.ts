// A restored terminal starts at its last known size, not a default, before any window attaches and resizes it.
// Warm: the daemon keeps a full-screen-style program running; nothing may resize it while main starts alone.
// Cold: the daemon and its history are gone; the pane's new shell must start at the grid main saved for it.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test, expect } from './helpers/orca-app'
import { TEST_REPO_PATH_FILE } from './global-setup'
import { attachRepoAndOpenTerminal, createRestartSession } from './helpers/orca-restart'
import { closeElectronAppForE2E } from './helpers/electron-process-shutdown'
import {
  execInTerminal,
  splitActiveTerminalPane,
  waitForActivePanePtyId,
  waitForActiveTerminalManager,
  waitForPaneCount
} from './helpers/terminal'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'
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
  let app: Awaited<ReturnType<typeof session.launch>>['app'] | undefined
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
    const shown = readSizes(programLog).at(-1)!.size
    await session.close(app)
    app = undefined

    // 2. Warm: main restarts alone; the program keeps running and nothing resizes it before the window.
    const linesAtQuit = readSizes(programLog).length
    let beforeWindow: string[] = []
    const warm = await session.launch({
      beforeFirstWindow: async () => {
        await expect
          .poll(() => readSizes(programLog).length, {
            timeout: 30_000,
            message: 'The program stopped across the restart'
          })
          .toBeGreaterThan(linesAtQuit + 5)
        beforeWindow = readSizes(programLog)
          .slice(linesAtQuit)
          .filter((line) => line.paneKey === programPane)
          .map((line) => line.size)
      }
    })
    app = warm.app
    // Only what the program saw before a window: the window may refit the pane once it draws.
    expect(new Set(beforeWindow)).toEqual(new Set([shown]))
    await closeElectronAppForE2E(app, { cleanupDaemonsForUserDataDir: session.userDataDir })
    app = undefined

    // 3. Cold, with no saved history (which carries its own size): only main's saved grid knows each pane's size.
    rmSync(path.join(session.userDataDir, 'terminal-history'), { recursive: true, force: true })
    const grids = savedGrids(session.userDataDir, tabId)
    expect(Object.keys(grids)).toHaveLength(2)
    const rcLine = `echo "$ORCA_PANE_KEY $(stty size)" >> '${shellLog}'\n`
    writeFileSync(path.join(home, '.zshrc'), rcLine)
    // Orca starts Bash as a login shell, which reads only the login files.
    writeFileSync(path.join(home, '.bash_profile'), rcLine)
    const cold = await session.launch({
      // No window yet: a client reading each terminal makes main start it by itself.
      beforeFirstWindow: async () => {
        let listed: { terminals: { handle: string }[] } = { terminals: [] }
        await expect
          .poll(
            async () => {
              const run = await runCompiledOrcaCli(session.userDataDir, [
                'terminal',
                'list',
                '--json'
              ])
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CLI's documented `terminal list --json` result; the length read below checks it.
              listed = (run.json?.ok ? run.json.result : listed) as typeof listed
              return listed.terminals.length
            },
            { timeout: 60_000, message: 'Main never listed the restored terminals' }
          )
          .toBeGreaterThan(0)
        for (const { handle } of listed.terminals) {
          await runCompiledOrcaCli(session.userDataDir, ['terminal', 'read', '--terminal', handle])
        }
        await expect
          .poll(() => new Set(readSizes(shellLog).map((line) => line.paneKey)).size, {
            timeout: 30_000,
            message: 'Main never started the restored panes before a window'
          })
          .toBe(2)
      }
    })
    app = cold.app
    await waitForSessionReady(cold.page)
    await expect
      .poll(() => new Set(readSizes(shellLog).map((line) => line.paneKey)).size, {
        timeout: 60_000,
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
