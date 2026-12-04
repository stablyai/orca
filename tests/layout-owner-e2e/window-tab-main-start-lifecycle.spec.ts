// Switch-on E2E coverage for main-owned window-tab terminal starts (PR #51934):
// in-place restart, daemon restart across active+hidden tabs, reload during planning & after start,
// refused creates, and commands exiting before view attach.
import { readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import type { ElectronApplication } from '@stablyai/playwright-test'
import { expect, test } from './helpers/orca-app'
import { attachRepoAndOpenTerminal, createRestartSession } from './helpers/orca-restart'
import { switchToWorktree, waitForSessionReady } from './helpers/store'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'
import { getTerminalContent } from './helpers/terminal-pane-identity'
import {
  GOLDEN_STUB_DIR,
  installSpawnSpy,
  isPidAlive,
  leafPaneKey,
  openTab,
  paneBinding,
  readLaunches,
  refuseWindowTabCreate,
  tabIdsOf,
  writeExitingAgent,
  writeFakeAgent,
  writeSlowReadyAgent,
  writeSlowVersionAgent
} from './helpers/window-tab-main-start-harness'

test('in-place account-switch restart stops the old terminal, binds a new one, and never reattaches to the old one', async ({
  testRepoPath
}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Main starts window tabs only on the layout-owner path')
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
    await installSpawnSpy(app)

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
    expect(isPidAlive(firstPid)).toBe(true)

    await page.evaluate(
      (ptyId) =>
        window.__store!.setState((state) => ({
          pendingPaneAccountRestarts: { ...state.pendingPaneAccountRestarts, [ptyId]: 'codex' }
        })),
      before.ptyId
    )

    await expect.poll(() => readLaunches(log, before.paneKey).length, { timeout: 30_000 }).toBe(2)
    await expect
      .poll(async () => (await paneBinding(page, restartTab))?.ptyId ?? null, { timeout: 30_000 })
      .not.toBe(before.ptyId)
    const after = (await paneBinding(page, restartTab))!
    expect(after.ptyId).not.toBe(before.ptyId)

    await expect.poll(() => isPidAlive(firstPid), { timeout: 15_000 }).toBe(false)
    const secondPid = readLaunches(log, before.paneKey)[1]!.pid
    expect(secondPid).not.toBe(firstPid)
    expect(isPidAlive(secondPid)).toBe(true)

    await page.evaluate(
      (id) => window.api.pty.write(id, 'AFTER_RESTART_LIVE', 'driving'),
      after.ptyId
    )
    await expect
      .poll(() => readFileSync(input, 'utf8'), { timeout: 15_000 })
      .toContain(`${before.paneKey} AFTER_RESTART_LIVE`)

    await page.waitForTimeout(3_000)
    expect(readLaunches(log, before.paneKey)).toHaveLength(2)
    const windowSpawns = await app.evaluate(() => globalThis.__windowSpawnTabs586 ?? [])
    expect(windowSpawns.filter((id) => id === restartTab)).toEqual([])
    await expect(page.getByText('The terminal could not start')).toHaveCount(0)
  } finally {
    await session.dispose(app)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('daemon restart while multiple main-started tabs (active and hidden) are open gives every tab a live terminal', async ({
  testRepoPath
}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Main starts window tabs only on the layout-owner path')
  test.skip(process.platform === 'win32', 'Uses POSIX node scripts as the agent')
  test.setTimeout(240_000)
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
          agentCmdOverrides: { codex: command, autohand: command },
          agentDefaultArgs: { codex: '', autohand: '' }
        }),
      agent
    )
    await expect.poll(() => tabIdsOf(page, worktreeId), { timeout: 30_000 }).toHaveLength(1)
    const [firstTab] = await tabIdsOf(page, worktreeId)
    await expect.poll(() => paneBinding(page, firstTab!), { timeout: 30_000 }).not.toBeNull()
    await installSpawnSpy(app)

    // Open two main-started tabs without reloading in between so paneStartOwner remains 'main'.
    const draftTab = await openTab(page, worktreeId, {
      launchAgent: 'autohand',
      pendingStartup: {
        command: agent,
        launchConfig: { agentCommand: agent, agentArgs: '', agentEnv: {} },
        launchAgent: 'autohand',
        launchToken: 'daemon-restart-draft-token',
        draftPrompt: 'DAEMON_RESTART_DRAFT'
      }
    })
    await expect.poll(() => paneBinding(page, draftTab), { timeout: 30_000 }).not.toBeNull()
    const draftBefore = (await paneBinding(page, draftTab))!
    await expect
      .poll(() => readLaunches(log, draftBefore.paneKey).length, { timeout: 30_000 })
      .toBe(1)
    await expect
      .poll(() => readFileSync(input, 'utf8'), { timeout: 30_000 })
      .toContain('DAEMON_RESTART_DRAFT')

    const activeAgentTab = await openTab(page, worktreeId, {
      launchAgent: 'codex',
      pendingStartup: {
        command: agent,
        launchConfig: { agentCommand: agent, agentArgs: '', agentEnv: {} },
        launchAgent: 'codex'
      }
    })
    await expect.poll(() => paneBinding(page, activeAgentTab), { timeout: 30_000 }).not.toBeNull()
    const activeBefore = (await paneBinding(page, activeAgentTab))!
    await expect
      .poll(() => readLaunches(log, activeBefore.paneKey).length, { timeout: 30_000 })
      .toBe(1)
    const activePidBefore = readLaunches(log, activeBefore.paneKey)[0]!.pid
    const draftPidBefore = readLaunches(log, draftBefore.paneKey)[0]!.pid

    await page.evaluate(() => window.api.pty.management.restart())
    await expect.poll(() => isPidAlive(activePidBefore), { timeout: 20_000 }).toBe(false)
    await expect.poll(() => isPidAlive(draftPidBefore), { timeout: 20_000 }).toBe(false)

    // 1. Active main-started agent tab gets a live replacement terminal.
    await expect
      .poll(() => readLaunches(log, activeBefore.paneKey).length, { timeout: 45_000 })
      .toBe(2)
    expect(isPidAlive(readLaunches(log, activeBefore.paneKey)[1]!.pid)).toBe(true)
    await expect
      .poll(
        async () => {
          const bound = await paneBinding(page, activeAgentTab)
          if (bound) {
            await page.evaluate(
              (id) => window.api.pty.write(id, 'ACTIVE_LIVE', 'driving'),
              bound.ptyId
            )
          }
          return readFileSync(input, 'utf8')
        },
        { timeout: 30_000, intervals: [1_500] }
      )
      .toContain(`${activeBefore.paneKey} ACTIVE_LIVE`)

    // 2. Hidden main-started draft tab gets a live replacement when revealed, without re-pasting the draft.
    await page.evaluate((id) => window.__store!.getState().setActiveTab(id), draftTab)
    await expect
      .poll(() => readLaunches(log, draftBefore.paneKey).length, { timeout: 45_000 })
      .toBe(2)
    expect(isPidAlive(readLaunches(log, draftBefore.paneKey)[1]!.pid)).toBe(true)
    await expect
      .poll(
        async () => {
          const bound = await paneBinding(page, draftTab)
          if (bound) {
            await page.evaluate(
              (id) => window.api.pty.write(id, 'DRAFT_TAB_LIVE', 'driving'),
              bound.ptyId
            )
          }
          return readFileSync(input, 'utf8')
        },
        { timeout: 30_000, intervals: [1_500] }
      )
      .toContain(`${draftBefore.paneKey} DRAFT_TAB_LIVE`)

    // 3. Initial plain shell tab gets a live replacement when revealed.
    await page.evaluate((id) => window.__store!.getState().setActiveTab(id), firstTab!)
    await expect
      .poll(
        async () => {
          const bound = await paneBinding(page, firstTab!)
          if (bound) {
            await page.evaluate(
              (id) => window.api.pty.write(id, 'echo FIRST_LIVE_$((20+22))_OK\r', 'driving'),
              bound.ptyId
            )
          }
          return getTerminalContent(page)
        },
        { timeout: 45_000, intervals: [2_000] }
      )
      .toContain('FIRST_LIVE_42_OK')

    expect(readFileSync(input, 'utf8').split('DAEMON_RESTART_DRAFT').length - 1).toBe(1)
    await expect(page.getByText('The terminal could not start')).toHaveCount(0)
  } finally {
    await session.dispose(app)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('window reload during agent-launch planning and right after start produces one start, one draft paste, and re-seeded status', async ({
  testRepoPath
}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Main starts window tabs only on the layout-owner path')
  test.skip(process.platform === 'win32', 'Uses POSIX scripts as the agent')
  test.setTimeout(240_000)
  const dir = testInfo.outputPath()
  const { agent, log, input } = writeFakeAgent(dir)
  const slowVersion = writeSlowVersionAgent(dir, agent, 3.5)
  const slowReady = writeSlowReadyAgent(dir, log, input, 2_500)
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
      ({ command, slow }) =>
        window.__store!.getState().updateSettings({
          agentCmdOverrides: { opencode: slow, autohand: command },
          agentDefaultArgs: { opencode: '', autohand: '' }
        }),
      { command: slowReady, slow: slowVersion }
    )
    await expect.poll(() => tabIdsOf(page, worktreeId), { timeout: 30_000 }).toHaveLength(1)
    await installSpawnSpy(app)

    // Tab 1: starts right before reload with a draft (readiness delayed past reload) and initial status.
    const afterStartTab = await openTab(page, worktreeId, {
      launchAgent: 'autohand',
      pendingStartup: {
        command: slowReady,
        launchConfig: { agentCommand: slowReady, agentArgs: '', agentEnv: {} },
        launchAgent: 'autohand',
        launchToken: 'reload-after-start-token',
        draftPrompt: 'RELOAD_AFTER_START_DRAFT',
        initialAgentStatus: { agent: 'autohand', prompt: 'AFTER_START_STATUS' }
      }
    })
    const afterStartPane = await leafPaneKey(page, afterStartTab)
    await expect.poll(() => readLaunches(log, afterStartPane).length, { timeout: 30_000 }).toBe(1)

    // Tab 2: agentLaunch planning (slow --version probe) with an initial status.
    const planningTab = await openTab(page, worktreeId, {
      launchAgent: 'opencode',
      pendingStartup: {
        command: '',
        launchAgent: 'opencode',
        launchToken: 'reload-planning-token',
        initialAgentStatus: { agent: 'opencode', prompt: 'PLANNING_RELOAD_STATUS' },
        agentLaunch: {
          launch: {
            agent: 'opencode',
            target: { kind: 'existing', worktree: `id:${worktreeId}` },
            sessionOptions: { model: 'test/fake-model' }
          }
        }
      }
    })
    const planningPane = await leafPaneKey(page, planningTab)
    await page.waitForTimeout(1_000)
    expect(readLaunches(log, planningPane)).toHaveLength(0)

    await page.reload()
    await waitForSessionReady(page)
    await switchToWorktree(page, worktreeId)

    await page.evaluate((id) => window.__store!.getState().setActiveTab(id), planningTab)
    await expect.poll(() => readLaunches(log, planningPane).length, { timeout: 60_000 }).toBe(1)
    expect(readLaunches(log, planningPane)[0]!.argv.join(' ')).toContain('test/fake-model')
    await expect.poll(() => paneBinding(page, planningTab), { timeout: 30_000 }).not.toBeNull()
    await expect
      .poll(
        () =>
          page.evaluate(
            (key) => window.__store!.getState().agentStatusByPaneKey.get(key)?.prompt ?? null,
            planningPane
          ),
        { timeout: 15_000 }
      )
      .toBe('PLANNING_RELOAD_STATUS')

    await page.evaluate((id) => window.__store!.getState().setActiveTab(id), afterStartTab)
    await expect.poll(() => paneBinding(page, afterStartTab), { timeout: 30_000 }).not.toBeNull()
    await expect
      .poll(() => readFileSync(input, 'utf8'), { timeout: 30_000 })
      .toContain('RELOAD_AFTER_START_DRAFT')
    await expect
      .poll(
        () =>
          page.evaluate(
            (key) => window.__store!.getState().agentStatusByPaneKey.get(key)?.prompt ?? null,
            afterStartPane
          ),
        { timeout: 15_000 }
      )
      .toBe('AFTER_START_STATUS')

    await page.waitForTimeout(4_000)
    expect(readLaunches(log, planningPane)).toHaveLength(1)
    expect(readLaunches(log, afterStartPane)).toHaveLength(1)
    expect(readFileSync(input, 'utf8').split('RELOAD_AFTER_START_DRAFT').length - 1).toBe(1)
    const windowSpawns = await app.evaluate(() => globalThis.__windowSpawnTabs586 ?? [])
    expect(windowSpawns.filter((id) => id === planningTab || id === afterStartTab)).toEqual([])
    await expect(page.getByText('The terminal could not start')).toHaveCount(0)
  } finally {
    await session.dispose(app)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('refused create starts no terminal anywhere, and commands exiting before view attach keep their tab open across reload', async ({
  testRepoPath
}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Main starts window tabs only on the layout-owner path')
  test.skip(process.platform === 'win32', 'Uses POSIX node scripts as the agent')
  test.setTimeout(240_000)
  const dir = testInfo.outputPath()
  const { agent, log, input } = writeFakeAgent(dir)
  const exiting = writeExitingAgent(dir, log)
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
          agentCmdOverrides: { codex: command, opencode: command, autohand: command },
          agentDefaultArgs: { codex: '', opencode: '', autohand: '' }
        }),
      agent
    )
    await expect.poll(() => tabIdsOf(page, worktreeId), { timeout: 30_000 }).toHaveLength(1)
    await installSpawnSpy(app)
    const refusedPrefix = 'refused-586-'
    await refuseWindowTabCreate(app, refusedPrefix)

    const refusedDraftTab = await openTab(page, worktreeId, {
      id: `${refusedPrefix}draft-${crypto.randomUUID()}`,
      launchAgent: 'autohand',
      pendingStartup: {
        command: agent,
        launchConfig: { agentCommand: agent, agentArgs: '', agentEnv: {} },
        launchAgent: 'autohand',
        launchToken: 'refused-draft-token',
        draftPrompt: 'REFUSED_DRAFT_NEVER_PASTED'
      }
    })
    const refusedDraftPane = await leafPaneKey(page, refusedDraftTab)
    const refusedModelTab = await openTab(page, worktreeId, {
      id: `${refusedPrefix}model-${crypto.randomUUID()}`,
      launchAgent: 'opencode',
      pendingStartup: {
        launchAgent: 'opencode',
        sessionOptions: { model: 'test/fake-model' }
      }
    })
    const refusedModelPane = await leafPaneKey(page, refusedModelTab)

    await expect
      .poll(() => tabIdsOf(page, worktreeId), { timeout: 30_000 })
      .not.toContain(refusedDraftTab)
    await expect
      .poll(() => tabIdsOf(page, worktreeId), { timeout: 30_000 })
      .not.toContain(refusedModelTab)

    const bgExitedTab = await openTab(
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
    const bgExitedPane = await leafPaneKey(page, bgExitedTab)
    await expect.poll(() => readLaunches(log, bgExitedPane).length, { timeout: 30_000 }).toBe(1)
    await page.waitForTimeout(1_500)
    await page.evaluate((id) => window.__store!.getState().setActiveTab(id), bgExitedTab)
    await page.waitForTimeout(1_500)
    expect(await tabIdsOf(page, worktreeId)).toContain(bgExitedTab)

    const fgExitedTab = await openTab(page, worktreeId, {
      launchAgent: 'autohand',
      pendingStartup: {
        command: `exec ${exiting}`,
        launchConfig: { agentCommand: exiting, agentArgs: '', agentEnv: {} },
        launchAgent: 'autohand'
      }
    })
    const fgExitedPane = await leafPaneKey(page, fgExitedTab)
    await expect.poll(() => readLaunches(log, fgExitedPane).length, { timeout: 30_000 }).toBe(1)
    await page.waitForTimeout(2_000)
    expect(await tabIdsOf(page, worktreeId)).toContain(fgExitedTab)

    await page.reload()
    await waitForSessionReady(page)
    await switchToWorktree(page, worktreeId)
    await page.evaluate((id) => window.__store!.getState().setActiveTab(id), bgExitedTab)
    await page.waitForTimeout(2_000)
    await page.evaluate((id) => window.__store!.getState().setActiveTab(id), fgExitedTab)
    await page.waitForTimeout(2_000)

    expect(await tabIdsOf(page, worktreeId)).toContain(bgExitedTab)
    expect(await tabIdsOf(page, worktreeId)).toContain(fgExitedTab)
    expect(readLaunches(log, bgExitedPane)).toHaveLength(1)
    expect(readLaunches(log, fgExitedPane)).toHaveLength(1)
    expect(readLaunches(log, refusedDraftPane)).toHaveLength(0)
    expect(readLaunches(log, refusedModelPane)).toHaveLength(0)
    expect(readFileSync(input, 'utf8')).not.toContain('REFUSED_DRAFT_NEVER_PASTED')

    const { windowSpawns, terminalCreates, createAgentSessions } = await app.evaluate(() => ({
      windowSpawns: globalThis.__windowSpawnTabs586 ?? [],
      terminalCreates: globalThis.__terminalCreateTabs586 ?? [],
      createAgentSessions: globalThis.__createAgentSessionCount586 ?? 0
    }))
    expect(
      windowSpawns.filter((id) =>
        [refusedDraftTab, refusedModelTab, bgExitedTab, fgExitedTab].includes(id)
      )
    ).toEqual([])
    expect(
      terminalCreates.filter((id) => id === refusedDraftTab || id === refusedModelTab)
    ).toEqual([])
    expect(createAgentSessions).toBe(0)
    await expect(page.getByText('The terminal could not start')).toHaveCount(0)
  } finally {
    await session.dispose(app)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('in-place account-switch restart after a window reload starts in main, never through window pty:spawn', async ({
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
    expect(isPidAlive(firstPid)).toBe(true)

    // Reload wipes the renderer's in-memory paneStartOwner map; the restored pane must still restart in main.
    await page.reload()
    await waitForSessionReady(page)
    await switchToWorktree(page, worktreeId)
    await page.evaluate((id) => window.__store!.getState().setActiveTab(id), restartTab)
    await expect.poll(() => paneBinding(page, restartTab), { timeout: 30_000 }).toEqual(before)
    expect(readLaunches(log, before.paneKey)).toHaveLength(1)

    await installSpawnSpy(app)
    await page.evaluate(
      (ptyId) =>
        window.__store!.setState((state) => ({
          pendingPaneAccountRestarts: { ...state.pendingPaneAccountRestarts, [ptyId]: 'codex' }
        })),
      before.ptyId
    )

    await expect.poll(() => readLaunches(log, before.paneKey).length, { timeout: 30_000 }).toBe(2)
    await expect
      .poll(async () => (await paneBinding(page, restartTab))?.ptyId ?? null, { timeout: 30_000 })
      .not.toBe(before.ptyId)
    const after = (await paneBinding(page, restartTab))!
    expect(after.ptyId).not.toBe(before.ptyId)

    await expect.poll(() => isPidAlive(firstPid), { timeout: 15_000 }).toBe(false)
    const secondPid = readLaunches(log, before.paneKey)[1]!.pid
    expect(secondPid).not.toBe(firstPid)
    expect(isPidAlive(secondPid)).toBe(true)

    await page.evaluate(
      (id) => window.api.pty.write(id, 'AFTER_RELOAD_RESTART_LIVE', 'driving'),
      after.ptyId
    )
    await expect
      .poll(() => readFileSync(input, 'utf8'), { timeout: 15_000 })
      .toContain(`${before.paneKey} AFTER_RELOAD_RESTART_LIVE`)

    await page.waitForTimeout(2_000)
    expect(readLaunches(log, before.paneKey)).toHaveLength(2)
    const windowSpawns = await app.evaluate(() => globalThis.__windowSpawnTabs586 ?? [])
    expect(windowSpawns.filter((id) => id === restartTab)).toEqual([])
    await expect(page.getByText('The terminal could not start')).toHaveCount(0)
  } finally {
    await session.dispose(app)
    rmSync(dir, { recursive: true, force: true })
  }
})
