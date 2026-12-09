// Switch-on E2E: an account-switch restart of a pane whose tab is not shown (the detached restart)
// restarts in main after a reload; the window never spawns the replacement itself.
import { readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import type { ElectronApplication } from '@stablyai/playwright-test'
import { expect, test } from './helpers/orca-app'
import { attachRepoAndOpenTerminal, createRestartSession } from './helpers/orca-restart'
import { switchToWorktree, waitForSessionReady } from './helpers/store'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'
import {
  GOLDEN_STUB_DIR,
  installSpawnSpy,
  isPidAlive,
  openTab,
  paneBinding,
  readLaunches,
  tabIdsOf,
  writeFakeAgent
} from './helpers/window-tab-main-start-harness'

test('account-switch restart of a background pane after a window reload restarts in main', async ({
  testRepoPath
}, testInfo) => {
  test.skip(
    !LAYOUT_OWNER_SWITCH_ON,
    'Main starts restored pane restarts only on the layout-owner path'
  )
  test.skip(process.platform === 'win32', 'Uses POSIX node scripts as the agent')
  test.setTimeout(180_000)
  const dir = testInfo.outputPath()
  const { agent, log, input } = writeFakeAgent(dir)
  const session = createRestartSession(testInfo, {
    PATH: [GOLDEN_STUB_DIR, process.env.PATH ?? ''].join(path.delimiter)
  })
  let app: ElectronApplication | undefined
  try {
    const launched = await session.launch()
    app = launched.app
    const { page } = launched
    await waitForSessionReady(page)
    const worktreeId = await attachRepoAndOpenTerminal(page, testRepoPath)
    await page.evaluate(
      (command) =>
        window.__store!.getState().updateSettings({
          agentCmdOverrides: { codex: command },
          agentDefaultArgs: { codex: '' }
        }),
      agent
    )
    await expect.poll(() => tabIdsOf(page, worktreeId), { timeout: 30_000 }).toHaveLength(1)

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
    await expect.poll(() => readLaunches(log, before.paneKey).length, { timeout: 30_000 }).toBe(1)
    const firstPid = readLaunches(log, before.paneKey)[0]!.pid

    // Reload with no workspace shown (and no active repo fallback), so no pane mounts and the restart takes the detached path.
    await page.evaluate(() => {
      const store = window.__store!.getState()
      store.setActiveWorktree(null)
      store.setActiveRepo(null)
    })
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const sessionState = await window.api.session.get()
            return {
              activeWorktreeId: sessionState.activeWorktreeId,
              activeRepoId: sessionState.activeRepoId
            }
          }),
        { timeout: 15_000 }
      )
      .toEqual({ activeWorktreeId: null, activeRepoId: null })
    await page.reload()
    await waitForSessionReady(page)
    expect(await page.evaluate(() => window.__store!.getState().activeWorktreeId)).toBeNull()
    await expect.poll(() => paneBinding(page, restartTab), { timeout: 30_000 }).toEqual(before)

    await installSpawnSpy(app)
    await page.evaluate(
      (ptyId) =>
        window.__store!.setState((state) => ({
          pendingPaneAccountRestarts: {
            ...state.pendingPaneAccountRestarts,
            [ptyId]: 'codex'
          }
        })),
      before.ptyId
    )

    await expect.poll(() => readLaunches(log, before.paneKey).length, { timeout: 30_000 }).toBe(2)
    await expect
      .poll(async () => (await paneBinding(page, restartTab))?.ptyId ?? null, {
        timeout: 30_000
      })
      .not.toBe(before.ptyId)
    const after = (await paneBinding(page, restartTab))!
    await expect.poll(() => isPidAlive(firstPid), { timeout: 15_000 }).toBe(false)
    // The tab survives the old terminal's exit, and its terminal ids name the replacement.
    await expect
      .poll(
        () => page.evaluate((id) => window.__store!.getState().ptyIdsByTabId[id] ?? [], restartTab),
        { timeout: 15_000 }
      )
      .toEqual([after.ptyId])
    expect(
      await page.evaluate(() => window.__store!.getState().pendingPaneAccountRestarts)
    ).toEqual({})

    // Showing the tab attaches to main's replacement; it does not start another.
    await switchToWorktree(page, worktreeId)
    await page.evaluate((id) => window.__store!.getState().setActiveTab(id), restartTab)
    await page.evaluate(
      (id) => window.api.pty.write(id, 'BACKGROUND_RESTART_LIVE', 'driving'),
      after.ptyId
    )
    await expect
      .poll(() => readFileSync(input, 'utf8'), { timeout: 15_000 })
      .toContain(`${before.paneKey} BACKGROUND_RESTART_LIVE`)
    await page.waitForTimeout(2_000)
    expect(readLaunches(log, before.paneKey)).toHaveLength(2)
    expect((await paneBinding(page, restartTab))?.ptyId).toBe(after.ptyId)
    const windowSpawns = await app.evaluate(() => globalThis.__windowSpawnTabs586 ?? [])
    expect(windowSpawns.filter((id) => id === restartTab)).toEqual([])
    await expect(page.getByText('The terminal could not start')).toHaveCount(0)
  } finally {
    await session.dispose(app)
    rmSync(dir, { recursive: true, force: true })
  }
})
