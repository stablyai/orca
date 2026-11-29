// Second-round switch-on E2E coverage against PR #51934 (main-owned one-call window tab starts):
// sleep->sidebar wake, phone open of slept tab, held-pane Reopen, live-checked daemon restart,
// tab_exists refusal then fresh create, ui:createTerminal + activation initialCwd, and twin-host create.
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath
} from '../../src/main/daemon/launch/daemon-spawner'
import { PROTOCOL_VERSION } from '../../src/main/daemon/protocol/daemon-protocol-version'
import type { RuntimeMobileSessionTabsResult } from '../../src/shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeTerminalListResult } from '../../src/shared/terminal/runtime/runtime-terminal-contracts'
import { expect, test } from './helpers/orca-app'
import { attachRepoAndOpenTerminal, createRestartSession } from './helpers/orca-restart'
import { createDesktopMobilePairingOffer } from './helpers/paired-electron-client'
import { pairMobileClient, type PairedMobileClient } from './helpers/paired-mobile-client'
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
  tabIdsOf,
  writeFakeAgent
} from './helpers/window-tab-main-start-harness'

const NEWER_PROTOCOL = PROTOCOL_VERSION + 1
const HOLD_BANNER_TITLE = 'This terminal was opened in a newer version of Orca'

declare global {
  var __layoutApplyCreates586R2: string[] | undefined
}

async function sleepWorkspace(page: Page, worktreeId: string): Promise<void> {
  const outcomes = await page.evaluate((id) => {
    const self = { kind: 'self' as const }
    return window.api.worktrees.sleep({
      targets: [{ worktreeId: id, terminalHost: self, chatHosts: [self] }],
      markChatsAsleep: true
    })
  }, worktreeId)
  expect(outcomes.every((outcome) => outcome.failure === undefined)).toBe(true)
}

function startFakeNewerDaemon(dir: string, userDataDir: string): ChildProcess {
  const runtimeDir = path.join(userDataDir, 'daemon')
  mkdirSync(runtimeDir, { recursive: true })
  // Named so its command line reads as a terminal service, which reopenNewerDaemonTerminals checks.
  const fakeDaemonPath = path.join(dir, 'daemon-entry.mjs')
  writeFileSync(
    fakeDaemonPath,
    [
      "import { createServer } from 'node:net'",
      "import { rmSync } from 'node:fs'",
      'const socketPath = process.argv[2]',
      'rmSync(socketPath, { force: true })',
      'createServer(() => {}).listen(socketPath)'
    ].join('\n')
  )
  const socketPath = getDaemonSocketPath(runtimeDir, NEWER_PROTOCOL)
  const tokenPath = getDaemonTokenPath(runtimeDir, NEWER_PROTOCOL)
  writeFileSync(tokenPath, 'newer-token', { mode: 0o600 })
  const child = spawn(process.execPath, [fakeDaemonPath, socketPath, tokenPath], {
    stdio: 'ignore'
  })
  writeFileSync(
    getDaemonPidPath(runtimeDir, NEWER_PROTOCOL),
    JSON.stringify({ pid: child.pid, startedAtMs: Date.now() }),
    { mode: 0o600 }
  )
  return child
}

test('workspace sleep then sidebar wake revives window-created agent and draft tabs without re-pasting the draft', async ({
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
    await installSpawnSpy(app)

    const draftTab = await openTab(page, worktreeId, {
      launchAgent: 'autohand',
      pendingStartup: {
        command: agent,
        launchConfig: { agentCommand: agent, agentArgs: '', agentEnv: {} },
        launchAgent: 'autohand',
        launchToken: 'sleep-wake-draft-token',
        draftPrompt: 'SLEPT_SIDEBAR_DRAFT_ONCE'
      }
    })
    await expect.poll(() => paneBinding(page, draftTab), { timeout: 30_000 }).not.toBeNull()
    const draftBefore = (await paneBinding(page, draftTab))!
    await expect
      .poll(() => readLaunches(log, draftBefore.paneKey).length, { timeout: 30_000 })
      .toBe(1)
    await expect
      .poll(() => readFileSync(input, 'utf8'), { timeout: 30_000 })
      .toContain('SLEPT_SIDEBAR_DRAFT_ONCE')

    const agentTab = await openTab(page, worktreeId, {
      launchAgent: 'codex',
      pendingStartup: {
        command: agent,
        launchConfig: { agentCommand: agent, agentArgs: '', agentEnv: {} },
        launchAgent: 'codex'
      }
    })
    await expect.poll(() => paneBinding(page, agentTab), { timeout: 30_000 }).not.toBeNull()
    const agentBefore = (await paneBinding(page, agentTab))!
    await expect
      .poll(() => readLaunches(log, agentBefore.paneKey).length, { timeout: 30_000 })
      .toBe(1)

    const draftPidBefore = readLaunches(log, draftBefore.paneKey)[0]!.pid
    const agentPidBefore = readLaunches(log, agentBefore.paneKey)[0]!.pid

    await sleepWorkspace(page, worktreeId)
    await expect.poll(() => isPidAlive(draftPidBefore), { timeout: 20_000 }).toBe(false)
    await expect.poll(() => isPidAlive(agentPidBefore), { timeout: 20_000 }).toBe(false)
    await expect
      .poll(() => page.evaluate(() => window.__store!.getState().activeWorktreeId), {
        timeout: 15_000
      })
      .toBeNull()

    // Wake the workspace from the sidebar.
    await switchToWorktree(page, worktreeId)

    // 1. Active agent tab must wake into a live terminal.
    await page.evaluate((id) => window.__store!.getState().setActiveTab(id), agentTab)
    await expect
      .poll(() => readLaunches(log, agentBefore.paneKey).length, { timeout: 30_000 })
      .toBe(2)
    expect(isPidAlive(readLaunches(log, agentBefore.paneKey)[1]!.pid)).toBe(true)
    await expect
      .poll(
        async () => {
          const bound = await paneBinding(page, agentTab)
          if (bound) {
            await page.evaluate(
              (id) => window.api.pty.write(id, 'AGENT_WOKEN_LIVE', 'driving'),
              bound.ptyId
            )
          }
          return readFileSync(input, 'utf8')
        },
        { timeout: 20_000, intervals: [1_500] }
      )
      .toContain(`${agentBefore.paneKey} AGENT_WOKEN_LIVE`)

    // 2. Draft tab must wake into a live terminal without re-pasting the draft.
    await page.evaluate((id) => window.__store!.getState().setActiveTab(id), draftTab)
    await expect
      .poll(() => readLaunches(log, draftBefore.paneKey).length, { timeout: 30_000 })
      .toBe(2)
    expect(isPidAlive(readLaunches(log, draftBefore.paneKey)[1]!.pid)).toBe(true)
    expect(readFileSync(input, 'utf8').split('SLEPT_SIDEBAR_DRAFT_ONCE').length - 1).toBe(1)
    await expect(page.getByText('The terminal could not start')).toHaveCount(0)
  } finally {
    await session.dispose(app)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a phone opening a slept window-created tab wakes it into a live terminal', async ({
  testRepoPath
}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Main starts window tabs only on the layout-owner path')
  test.skip(process.platform === 'win32', 'Uses POSIX node scripts as the agent')
  test.setTimeout(240_000)
  const dir = testInfo.outputPath()
  const { agent, log, input } = writeFakeAgent(dir)
  const session = createRestartSession(testInfo, {
    PATH: [GOLDEN_STUB_DIR, process.env.PATH ?? ''].join(path.delimiter),
    ORCA_SERVER_LAYOUT_OWNER: 'main'
  })
  let app: ElectronApplication | undefined
  let phone: PairedMobileClient | undefined
  try {
    const launched = await session.launch()
    app = launched.app
    const { page } = launched
    await waitForSessionReady(page)
    const worktreeId = await attachRepoAndOpenTerminal(page, testRepoPath)
    await page.evaluate(
      (command) =>
        window.__store!.getState().updateSettings({
          agentCmdOverrides: { autohand: command },
          agentDefaultArgs: { autohand: '' }
        }),
      agent
    )
    await expect.poll(() => tabIdsOf(page, worktreeId), { timeout: 30_000 }).toHaveLength(1)
    const mobileOffer = await createDesktopMobilePairingOffer(page)
    phone = pairMobileClient(mobileOffer)

    const sleptTab = await openTab(page, worktreeId, {
      launchAgent: 'autohand',
      pendingStartup: {
        command: agent,
        launchConfig: { agentCommand: agent, agentArgs: '', agentEnv: {} },
        launchAgent: 'autohand',
        launchToken: 'phone-slept-token',
        draftPrompt: 'PHONE_SLEPT_DRAFT_ONCE'
      }
    })
    await expect.poll(() => paneBinding(page, sleptTab), { timeout: 30_000 }).not.toBeNull()
    const before = (await paneBinding(page, sleptTab))!
    await expect.poll(() => readLaunches(log, before.paneKey).length, { timeout: 30_000 }).toBe(1)
    await expect
      .poll(() => readFileSync(input, 'utf8'), { timeout: 30_000 })
      .toContain('PHONE_SLEPT_DRAFT_ONCE')
    const pidBefore = readLaunches(log, before.paneKey)[0]!.pid

    await sleepWorkspace(page, worktreeId)
    await expect.poll(() => isPidAlive(pidBefore), { timeout: 20_000 }).toBe(false)

    const listed = await phone.call<RuntimeMobileSessionTabsResult>('session.tabs.list', {
      worktree: `id:${worktreeId}`
    })
    const surface = listed.tabs.find(
      (tab) => tab.type === 'terminal' && tab.parentTabId === sleptTab
    )
    expect(surface).toBeDefined()

    const activated = await phone.request('session.tabs.activate', {
      worktree: `id:${worktreeId}`,
      tabId: surface!.id,
      notifyClients: false,
      navigation: 'caller',
      intent: 'user'
    })
    expect(activated.ok).toBe(true)

    await expect.poll(() => readLaunches(log, before.paneKey).length, { timeout: 30_000 }).toBe(2)
    expect(isPidAlive(readLaunches(log, before.paneKey)[1]!.pid)).toBe(true)
    const terminals = await phone.call<RuntimeTerminalListResult>('terminal.list', {
      worktree: `id:${worktreeId}`
    })
    expect(terminals.terminals.some((t) => t.tabId === sleptTab && t.connected)).toBe(true)
    expect(readFileSync(input, 'utf8').split('PHONE_SLEPT_DRAFT_ONCE').length - 1).toBe(1)
  } finally {
    phone?.dispose()
    await session.dispose(app)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('held-pane Reopen after a newer terminal service shows the Reopen card and gets a live terminal', async ({
  testRepoPath
}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Main starts window tabs only on the layout-owner path')
  test.skip(process.platform === 'win32', 'Uses POSIX sockets and node scripts')
  test.setTimeout(240_000)
  const dir = testInfo.outputPath()
  const { agent, log, input } = writeFakeAgent(dir)
  const session = createRestartSession(testInfo, {
    PATH: [GOLDEN_STUB_DIR, process.env.PATH ?? ''].join(path.delimiter)
  })
  let app: ElectronApplication | undefined
  let fakeNewerDaemon: ChildProcess | undefined
  try {
    // A newer build's terminal service is already present before launch so main discovers the hold.
    fakeNewerDaemon = startFakeNewerDaemon(dir, session.userDataDir)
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

    const heldTab = await openTab(page, worktreeId, {
      launchAgent: 'codex',
      pendingStartup: {
        command: agent,
        launchConfig: { agentCommand: agent, agentArgs: '', agentEnv: {} },
        launchAgent: 'codex'
      }
    })
    await expect.poll(() => paneBinding(page, heldTab), { timeout: 30_000 }).not.toBeNull()
    const before = (await paneBinding(page, heldTab))!
    await expect.poll(() => readLaunches(log, before.paneKey).length, { timeout: 30_000 }).toBe(1)
    await expect
      .poll(() => getTerminalContent(page), { timeout: 20_000 })
      .toContain('FAKE_AGENT_READY')
    const pidBefore = readLaunches(log, before.paneKey)[0]!.pid

    // Restarting this build's daemon while the newer service lives holds the pane on its history.
    await page.evaluate(() => window.api.pty.management.restart())
    await expect.poll(() => isPidAlive(pidBefore), { timeout: 20_000 }).toBe(false)

    await expect(page.getByText(HOLD_BANNER_TITLE)).toBeVisible({ timeout: 30_000 })
    // Remounting the held main-started pane routes its attach through attachPaneView -> onPaneAttachMiss('held').
    await page.evaluate(
      (id) => window.__store!.getState().remountTerminalTabForRecovery(id),
      heldTab
    )
    await expect(page.getByText(HOLD_BANNER_TITLE)).toBeVisible({ timeout: 30_000 })
    const reopenButton = page.getByRole('button', { name: 'Reopen terminal' })
    await expect(reopenButton).toBeVisible({ timeout: 15_000 })
    await reopenButton.click()

    await expect.poll(() => isPidAlive(fakeNewerDaemon!.pid!), { timeout: 20_000 }).toBe(false)
    await expect(page.getByText(HOLD_BANNER_TITLE)).toHaveCount(0, { timeout: 30_000 })
    await expect.poll(() => readLaunches(log, before.paneKey).length, { timeout: 30_000 }).toBe(2)
    expect(isPidAlive(readLaunches(log, before.paneKey)[1]!.pid)).toBe(true)
    await expect
      .poll(
        async () => {
          const bound = await paneBinding(page, heldTab)
          if (bound) {
            await page.evaluate(
              (id) => window.api.pty.write(id, 'HELD_REOPEN_LIVE', 'driving'),
              bound.ptyId
            )
          }
          return readFileSync(input, 'utf8')
        },
        { timeout: 20_000, intervals: [1_500] }
      )
      .toContain(`${before.paneKey} HELD_REOPEN_LIVE`)
  } finally {
    if (fakeNewerDaemon?.pid && isPidAlive(fakeNewerDaemon.pid)) {
      fakeNewerDaemon.kill('SIGKILL')
    }
    await session.dispose(app)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('daemon restart after a window-created tab was started, viewed, and checked while live gives it a live terminal', async ({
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
          agentCmdOverrides: { codex: command },
          agentDefaultArgs: { codex: '' }
        }),
      agent
    )
    await expect.poll(() => tabIdsOf(page, worktreeId), { timeout: 30_000 }).toHaveLength(1)

    const tabId = await openTab(page, worktreeId, {
      launchAgent: 'codex',
      pendingStartup: {
        command: agent,
        launchConfig: { agentCommand: agent, agentArgs: '', agentEnv: {} },
        launchAgent: 'codex'
      }
    })
    await expect.poll(() => paneBinding(page, tabId), { timeout: 30_000 }).not.toBeNull()
    const before = (await paneBinding(page, tabId))!
    const leafId = before.paneKey.slice(tabId.length + 1)
    await expect.poll(() => readLaunches(log, before.paneKey).length, { timeout: 30_000 }).toBe(1)
    await expect
      .poll(() => getTerminalContent(page), { timeout: 20_000 })
      .toContain('FAKE_AGENT_READY')
    const pidBefore = readLaunches(log, before.paneKey)[0]!.pid

    // A live ensureStarted probe (as resumeSleptPane issues) sees the terminal live without starting a second one.
    const checked = await page.evaluate(
      (pane) => window.api.worktrees.resumeSleptPane(pane, false),
      { worktreeId, tabId, leafId }
    )
    expect(checked).toBe(true)
    expect(readLaunches(log, before.paneKey)).toHaveLength(1)

    await page.evaluate(() => window.api.pty.management.restart())
    await expect.poll(() => isPidAlive(pidBefore), { timeout: 20_000 }).toBe(false)

    await expect.poll(() => readLaunches(log, before.paneKey).length, { timeout: 45_000 }).toBe(2)
    expect(isPidAlive(readLaunches(log, before.paneKey)[1]!.pid)).toBe(true)
    await expect
      .poll(
        async () => {
          const bound = await paneBinding(page, tabId)
          if (bound) {
            await page.evaluate(
              (id) => window.api.pty.write(id, 'DAEMON_RESTART_VIEWED_LIVE', 'driving'),
              bound.ptyId
            )
          }
          return readFileSync(input, 'utf8')
        },
        { timeout: 20_000, intervals: [1_500] }
      )
      .toContain(`${before.paneKey} DAEMON_RESTART_VIEWED_LIVE`)
    await expect(page.getByText('The terminal could not start')).toHaveCount(0)
  } finally {
    await session.dispose(app)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a refused tab_exists create does not poison a fresh create of that pane', async ({
  testRepoPath
}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Main starts window tabs only on the layout-owner path')
  test.skip(process.platform === 'win32', 'Uses POSIX shell commands')
  test.setTimeout(180_000)
  const dir = testInfo.outputPath()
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
    await expect.poll(() => tabIdsOf(page, worktreeId), { timeout: 30_000 }).toHaveLength(1)

    const targetTabId = `tab-exists-reuse-${crypto.randomUUID()}`
    const originalLeafId = crypto.randomUUID()
    const freshLeafId = crypto.randomUUID()

    // 1. Existing tab occupies targetTabId under originalLeafId.
    await openTab(page, worktreeId, { id: targetTabId, initialLeafId: originalLeafId })
    await expect.poll(() => paneBinding(page, targetTabId), { timeout: 30_000 }).not.toBeNull()

    // 2. One-call create with the same tabId and freshLeafId is refused as tab_exists.
    const refused = await page.evaluate(
      ({ wt, tabId, leafId }) =>
        window.api.runtime.call({
          method: 'terminal.create',
          params: {
            worktree: `id:${wt}`,
            windowTab: true,
            tabId,
            leafId,
            windowTabCreate: {
              type: 'createTerminalTab',
              workspace: wt,
              tabId,
              leafId,
              createdAt: Date.now(),
              creation: { defaultTitle: 'Refused duplicate' }
            }
          }
        }),
      { wt: worktreeId, tabId: targetTabId, leafId: freshLeafId }
    )
    expect(refused).toMatchObject({ ok: true, result: { refused: 'tab_exists' } })

    // 3. Close the original tab cleanly and create a fresh tab with (targetTabId, freshLeafId).
    const closed = await page.evaluate(
      ({ wt, tabId }) =>
        window.api.runtime.call({
          method: 'layout.apply',
          params: { command: { type: 'closeTabs', workspace: wt, tabIds: [tabId] } }
        }),
      { wt: worktreeId, tabId: targetTabId }
    )
    expect(closed).toMatchObject({ ok: true, result: { ok: true } })
    await expect
      .poll(() => tabIdsOf(page, worktreeId), { timeout: 15_000 })
      .not.toContain(targetTabId)

    const recreated = await page.evaluate(
      ({ wt, tabId, leafId }) =>
        window.api.runtime.call({
          method: 'layout.apply',
          params: {
            command: {
              type: 'createTerminalTab',
              workspace: wt,
              tabId,
              leafId,
              createdAt: Date.now(),
              creation: { defaultTitle: 'Fresh after refusal' }
            }
          }
        }),
      { wt: worktreeId, tabId: targetTabId, leafId: freshLeafId }
    )
    expect(recreated).toMatchObject({ ok: true, result: { ok: true } })
    await expect.poll(() => tabIdsOf(page, worktreeId), { timeout: 15_000 }).toContain(targetTabId)

    // Viewing the fresh tab must start a live terminal rather than staying dead from poisoned consumed.
    await page.evaluate((id) => window.__store!.getState().setActiveTab(id), targetTabId)
    await expect.poll(() => paneBinding(page, targetTabId), { timeout: 30_000 }).not.toBeNull()
    await expect
      .poll(
        async () => {
          const bound = await paneBinding(page, targetTabId)
          if (bound) {
            await page.evaluate(
              (id) =>
                window.api.pty.write(id, 'echo FRESH_AFTER_REFUSAL_$((20+22))_OK\r', 'driving'),
              bound.ptyId
            )
          }
          return getTerminalContent(page)
        },
        { timeout: 30_000, intervals: [1_500] }
      )
      .toContain('FRESH_AFTER_REFUSAL_42_OK')
  } finally {
    await session.dispose(app)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('workspace activation into a subfolder of the default checkout starts its initial terminal in main in that subfolder', async ({
  testRepoPath
}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Main starts window tabs only on the layout-owner path')
  test.skip(process.platform === 'win32', 'Uses POSIX shell commands')
  test.setTimeout(180_000)
  const dir = testInfo.outputPath()
  mkdirSync(dir, { recursive: true })
  const subDir = path.join(testRepoPath, 'packages', `sub-${Date.now()}`)
  mkdirSync(subDir, { recursive: true })
  const realSubDir = realpathSync(subDir)
  const session = createRestartSession(testInfo, {
    PATH: [GOLDEN_STUB_DIR, process.env.PATH ?? ''].join(path.delimiter)
  })
  let app: ElectronApplication | undefined
  try {
    const launched = await session.launch()
    app = launched.app
    const { page } = launched
    await waitForSessionReady(page)
    await installSpawnSpy(app)

    await page.evaluate(
      (folderPath) =>
        window.__store!.getState().openModal('confirm-add-project-from-folder', { folderPath }),
      subDir
    )
    const addProjectButton = page.getByRole('dialog').getByRole('button', { name: 'Add Project' })
    await expect(addProjectButton).toBeVisible({ timeout: 15_000 })
    await addProjectButton.click()

    await expect
      .poll(() => page.evaluate(() => window.__store!.getState().activeWorktreeId), {
        timeout: 30_000
      })
      .not.toBeNull()
    const worktreeId = (await page.evaluate(() => window.__store!.getState().activeWorktreeId))!
    await expect.poll(() => tabIdsOf(page, worktreeId), { timeout: 30_000 }).toHaveLength(1)
    const [initialTabId] = await tabIdsOf(page, worktreeId)
    await expect.poll(() => paneBinding(page, initialTabId!), { timeout: 30_000 }).not.toBeNull()

    const initialMarker = path.join(dir, 'initial-cwd.txt')
    await expect
      .poll(
        async () => {
          const bound = await paneBinding(page, initialTabId!)
          if (bound) {
            await page.evaluate(
              ({ id, marker }) =>
                window.api.pty.write(id, `pwd -P > ${JSON.stringify(marker)}\r`, 'driving'),
              { id: bound.ptyId, marker: initialMarker }
            )
          }
          try {
            return readFileSync(initialMarker, 'utf8').trim()
          } catch {
            return ''
          }
        },
        { timeout: 30_000, intervals: [1_500] }
      )
      .toBe(realSubDir)

    const windowSpawns = await app.evaluate(() => globalThis.__windowSpawnTabs586 ?? [])
    expect(windowSpawns.filter((id) => id === initialTabId)).toEqual([])
  } finally {
    await session.dispose(app)
    rmSync(subDir, { recursive: true, force: true })
    rmSync(dir, { recursive: true, force: true })
  }
})

test('ui:createTerminal with a startup command and cwd runs that command in main in the right cwd', async ({
  testRepoPath
}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Main starts window tabs only on the layout-owner path')
  test.skip(process.platform === 'win32', 'Uses POSIX shell commands')
  test.setTimeout(180_000)
  const dir = testInfo.outputPath()
  mkdirSync(dir, { recursive: true })
  const subDir = path.join(testRepoPath, 'packages', `ui-cmd-${Date.now()}`)
  mkdirSync(subDir, { recursive: true })
  const realSubDir = realpathSync(subDir)
  const uiMarker = path.join(dir, 'ui-create-terminal.txt')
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
    await expect.poll(() => tabIdsOf(page, worktreeId), { timeout: 30_000 }).toHaveLength(1)
    await installSpawnSpy(app)

    const tabsBeforeUiCreate = await tabIdsOf(page, worktreeId)
    await app.evaluate(
      ({ BrowserWindow }, payload) => {
        BrowserWindow.getAllWindows()[0]?.webContents.send('ui:createTerminal', payload)
      },
      {
        worktreeId,
        command: `printf 'UI_CMD_OK:%s\\n' "$(pwd -P)" > ${JSON.stringify(uiMarker)}`,
        cwd: subDir,
        title: 'UI Create Command'
      }
    )

    await expect
      .poll(() => tabIdsOf(page, worktreeId).then((ids) => ids.length), { timeout: 15_000 })
      .toBe(tabsBeforeUiCreate.length + 1)
    const uiCreatedTabId = (await tabIdsOf(page, worktreeId)).find(
      (id) => !tabsBeforeUiCreate.includes(id)
    )!
    await expect
      .poll(
        () => {
          try {
            return readFileSync(uiMarker, 'utf8').trim()
          } catch {
            return ''
          }
        },
        { timeout: 30_000 }
      )
      .toBe(`UI_CMD_OK:${realSubDir}`)

    const windowSpawns = await app.evaluate(() => globalThis.__windowSpawnTabs586 ?? [])
    expect(windowSpawns.filter((id) => id === uiCreatedTabId)).toEqual([])
  } finally {
    await session.dispose(app)
    rmSync(subDir, { recursive: true, force: true })
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a twin-host host_not_owned create starts once in the window with no redundant layout.apply', async ({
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
          agentCmdOverrides: { autohand: command },
          agentDefaultArgs: { autohand: '' }
        }),
      agent
    )
    await expect.poll(() => tabIdsOf(page, worktreeId), { timeout: 30_000 }).toHaveLength(1)
    await installSpawnSpy(app)

    const twinPrefix = 'twin-586-'
    // Create a twin workspace id present in both local and paired-server rows that local main does not hold in its layout.
    const twinWorktreeId = await page.evaluate((wtId) => {
      const state = window.__store!.getState()
      const repoId = wtId.split('::')[0]!
      const localRow = (state.worktreesByRepo[repoId] ?? []).find((w) => w.id === wtId)
      if (!localRow) {
        throw new Error(`Worktree ${wtId} not found`)
      }
      const twinId = `${repoId}::${localRow.path}#twin-unowned`
      window.__store!.setState((prev) => ({
        activeWorktreeId: twinId,
        activeWorkspaceExecutionHostId: null,
        worktreesByRepo: {
          ...prev.worktreesByRepo,
          [repoId]: [
            ...(prev.worktreesByRepo[repoId] ?? []),
            {
              ...localRow,
              id: twinId,
              hostId: 'local',
              displayName: 'twin-local'
            },
            {
              ...localRow,
              id: twinId,
              displayName: 'twin-remote',
              hostId: 'runtime:env-twin',
              runtimeOwnerEnvironmentId: 'env-twin'
            }
          ]
        }
      }))
      return twinId
    }, worktreeId)

    await app.evaluate(({ ipcMain }, prefix) => {
      type Handler = (event: unknown, args: { method?: string; params?: unknown }) => unknown
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Electron keeps invoke handlers in this private map; the test wraps them.
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
        ._invokeHandlers
      const call = handlers.get('runtime:call')!
      const layoutApplyCreates: string[] = []
      globalThis.__layoutApplyCreates586R2 = layoutApplyCreates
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
          return {
            id: 'desktop-ipc',
            ok: false,
            error: { code: 'host_not_owned', message: 'host_not_owned' }
          }
        }
        if (
          args?.method === 'layout.apply' &&
          params &&
          typeof params === 'object' &&
          'command' in params
        ) {
          const cmd = params.command
          if (
            cmd &&
            typeof cmd === 'object' &&
            'type' in cmd &&
            cmd.type === 'createTerminalTab' &&
            'tabId' in cmd &&
            String(cmd.tabId).startsWith(prefix)
          ) {
            layoutApplyCreates.push(String(cmd.tabId))
            return { id: 'desktop-ipc', ok: true, result: { ok: false, code: 'host_not_owned' } }
          }
        }
        return call(event, args)
      })
    }, twinPrefix)

    const twinTab = await page.evaluate(
      ({ wtId, tabId, command }) => {
        const state = window.__store!.getState()
        const tab = state.createTab(wtId, undefined, undefined, {
          id: tabId,
          launchAgent: 'autohand',
          pendingStartup: {
            command,
            launchConfig: { agentCommand: command, agentArgs: '', agentEnv: {} },
            launchAgent: 'autohand',
            launchToken: 'twin-draft-token',
            draftPrompt: 'TWIN_HOST_DRAFT_ONCE'
          }
        })
        // Stamp the tab's host row so the pane resolves its local transport while the workspace id remains a twin.
        window.__store!.setState((prev) => ({
          unifiedTabsByWorktree: {
            ...prev.unifiedTabsByWorktree,
            [wtId]: (prev.unifiedTabsByWorktree[wtId] ?? []).map((entry) =>
              entry.entityId === tab.id ? { ...entry, executionHostId: 'local' } : entry
            )
          }
        }))
        state.setActiveTab(tab.id)
        return tab.id
      },
      { wtId: twinWorktreeId, tabId: `${twinPrefix}${crypto.randomUUID()}`, command: agent }
    )
    const twinPane = await leafPaneKey(page, twinTab)

    await expect.poll(() => readLaunches(log, twinPane).length, { timeout: 30_000 }).toBe(1)
    await expect
      .poll(() => readFileSync(input, 'utf8'), { timeout: 30_000 })
      .toContain('TWIN_HOST_DRAFT_ONCE')
    await page.waitForTimeout(2_000)

    const { windowSpawns, layoutApplyCreates } = await app.evaluate(() => ({
      windowSpawns: globalThis.__windowSpawnTabs586 ?? [],
      layoutApplyCreates: globalThis.__layoutApplyCreates586R2 ?? []
    }))
    expect(readLaunches(log, twinPane)).toHaveLength(1)
    expect(windowSpawns.filter((id) => id === twinTab)).toEqual([twinTab])
    expect(layoutApplyCreates).toEqual([])
    expect(readFileSync(input, 'utf8').split('TWIN_HOST_DRAFT_ONCE').length - 1).toBe(1)
  } finally {
    await session.dispose(app)
    rmSync(dir, { recursive: true, force: true })
  }
})
