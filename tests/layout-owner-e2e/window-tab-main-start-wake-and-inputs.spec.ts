// Switch-on E2E coverage for window tabs main writes and starts in one call (PR #51934): a slept
// tab wakes from the sidebar and a phone; a held pane's Reopen, a daemon restart after the tab was
// viewed, a repeated (tab_exists) create, and a startup command and a first terminal's cwd.
import { spawn, type ChildProcess } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'
import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import type { RuntimeMobileSessionTabsResult } from '../../src/shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath
} from '../../src/main/daemon/launch/daemon-spawner'
import { PROTOCOL_VERSION } from '../../src/main/daemon/protocol/daemon-protocol-version'
import { expect, test } from './helpers/orca-app'
import { attachRepoAndOpenTerminal, createRestartSession } from './helpers/orca-restart'
import { ensureTerminalVisible, switchToWorktree, waitForSessionReady } from './helpers/store'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'
import { getTerminalContent } from './helpers/terminal-pane-identity'
import { createDesktopMobilePairingOffer } from './helpers/paired-electron-client'
import { pairMobileClient, type PairedMobileClient } from './helpers/paired-mobile-client'
import { activateWorkspaceByClick, sleepWorkspaceViaSidebar } from './helpers/slept-workspace-probe'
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

type Session = ReturnType<typeof createRestartSession>

// A draft goes to an agent that takes it after start (pasted), so the draft tab runs autohand.
const agentStartup = (agent: string, draftPrompt?: string) => {
  const launchAgent = draftPrompt ? ('autohand' as const) : ('codex' as const)
  return {
    launchAgent,
    pendingStartup: {
      command: agent,
      launchConfig: { agentCommand: agent, agentArgs: '', agentEnv: {} },
      launchAgent,
      ...(draftPrompt ? { launchToken: `${draftPrompt}-token`, draftPrompt } : {})
    }
  }
}

async function launchWithFakeCodex(
  session: Session,
  testRepoPath: string,
  agent: string
): Promise<{ app: ElectronApplication; page: Page; worktreeId: string }> {
  const { app, page } = await session.launch()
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
  return { app, page, worktreeId }
}

/** The agent's hook reports a resumable session, as Codex does once it is working. */
async function reportResumableSession(
  page: Page,
  worktreeId: string,
  paneKey: string,
  sessionId: string
): Promise<void> {
  await page.evaluate(
    ({ key, wt, id }) =>
      window
        .__store!.getState()
        .setAgentStatus(
          key,
          { state: 'working', prompt: 'finish the task', agentType: 'codex' },
          'Codex',
          undefined,
          { worktreeId: wt },
          { providerSession: { key: 'session_id', id } }
        ),
    { key: paneKey, wt: worktreeId, id: sessionId }
  )
}

async function sleepWorkspace(page: Page, worktreeId: string, pids: number[]): Promise<void> {
  await sleepWorkspaceViaSidebar(page, worktreeId)
  for (const pid of pids) {
    await expect.poll(() => isPidAlive(pid), { timeout: 30_000 }).toBe(false)
  }
  await expect
    .poll(
      () =>
        page.evaluate(
          (id) =>
            Object.values(window.__store!.getState().sleepingAgentSessionsByPaneKey).filter(
              (record) => record.worktreeId === id
            ).length,
          worktreeId
        ),
      { timeout: 30_000, message: 'Sleep kept no resume record for the agent panes' }
    )
    .toBeGreaterThanOrEqual(pids.length)
}

/** Types into the pane's bound terminal until the agent there logs it: the pane runs a live agent. */
async function expectLiveAgent(
  page: Page,
  tabId: string,
  paneKey: string,
  input: string,
  marker: string
): Promise<void> {
  await expect
    .poll(
      async () => {
        const bound = await paneBinding(page, tabId)
        if (bound) {
          await page.evaluate(({ id, text }) => window.api.pty.write(id, text, 'driving'), {
            id: bound.ptyId,
            text: marker
          })
        }
        return readFileSync(input, 'utf8')
      },
      { timeout: 45_000, intervals: [1_500], message: `${tabId} never ran a live agent` }
    )
    .toContain(`${paneKey} ${marker}`)
}

/** What the window shows for a pane: its start status, binding and resume record. */
async function paneStartState(page: Page, tabId: string, paneKey: string): Promise<string> {
  return page.evaluate(
    ({ tab, key }) => {
      const state = window.__store!.getState()
      return JSON.stringify({
        start: state.terminalPaneStartsByPaneKey[key] ?? null,
        ptyIds: state.ptyIdsByTabId[tab] ?? null,
        sleeping: Boolean(state.sleepingAgentSessionsByPaneKey[key]),
        activeTab: state.activeTabId
      })
    },
    { tab: tabId, key: paneKey }
  )
}

async function windowSpawnedTabs(app: ElectronApplication): Promise<string[]> {
  return app.evaluate(() => globalThis.__windowSpawnTabs586 ?? [])
}

async function phoneOpensTab(
  phone: PairedMobileClient,
  worktreeId: string,
  tabId: string
): Promise<void> {
  let surfaceId: string | undefined
  await expect
    .poll(
      async () => {
        const listed = await phone.call<RuntimeMobileSessionTabsResult>('session.tabs.list', {
          worktree: `id:${worktreeId}`
        })
        surfaceId = listed.tabs.find(
          (tab) => tab.type === 'terminal' && tab.parentTabId === tabId
        )?.id
        return surfaceId
      },
      { timeout: 30_000, message: `The phone never listed ${tabId}` }
    )
    .toBeDefined()
  await phone.request('session.tabs.activate', {
    worktree: `id:${worktreeId}`,
    tabId: surfaceId!,
    notifyClients: false,
    navigation: 'caller',
    intent: 'user'
  })
}

type SleptTabs = {
  app: ElectronApplication
  page: Page
  worktreeId: string
  log: string
  input: string
  agentTab: string
  agentPane: string
  draftTab: string
  draftPane: string
}

/**
 * A window agent tab and a window draft tab, each started by main's one-call create, viewed,
 * reporting a resumable session, then slept from the sidebar.
 */
async function withSleptWindowTabs(
  testRepoPath: string,
  testInfo: Parameters<Parameters<typeof test>[2]>[1],
  run: (slept: SleptTabs) => Promise<void>
): Promise<void> {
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
    const launched = await launchWithFakeCodex(session, testRepoPath, agent)
    app = launched.app
    const { page, worktreeId } = launched
    await installSpawnSpy(app)

    const agentTab = await openTab(page, worktreeId, agentStartup(agent))
    await expect.poll(() => paneBinding(page, agentTab), { timeout: 30_000 }).not.toBeNull()
    const draftTab = await openTab(page, worktreeId, agentStartup(agent, 'SLEEP_WAKE_DRAFT'))
    await expect.poll(() => paneBinding(page, draftTab), { timeout: 30_000 }).not.toBeNull()
    const agentPane = (await paneBinding(page, agentTab))!.paneKey
    const draftPane = (await paneBinding(page, draftTab))!.paneKey
    await expect.poll(() => readLaunches(log, agentPane).length, { timeout: 30_000 }).toBe(1)
    await expect.poll(() => readLaunches(log, draftPane).length, { timeout: 30_000 }).toBe(1)
    await expect
      .poll(() => readFileSync(input, 'utf8'), { timeout: 30_000 })
      .toContain('SLEEP_WAKE_DRAFT')
    await page.evaluate((id) => window.__store!.getState().setActiveTab(id), agentTab)

    for (const [paneKey, sessionId] of [
      [agentPane, 'sleep-wake-agent'],
      [draftPane, 'sleep-wake-draft']
    ] as const) {
      session.seedCodexResumeRollout(sessionId, testRepoPath)
      await reportResumableSession(page, worktreeId, paneKey, sessionId)
    }
    await sleepWorkspace(page, worktreeId, [
      readLaunches(log, agentPane)[0]!.pid,
      readLaunches(log, draftPane)[0]!.pid
    ])

    await run({
      app,
      page,
      worktreeId,
      log,
      input,
      agentTab,
      agentPane,
      draftTab,
      draftPane
    })

    // Long enough for a second start or a second draft paste to show.
    await page.waitForTimeout(4_000)
    expect(readFileSync(input, 'utf8').split('SLEEP_WAKE_DRAFT').length - 1).toBe(1)
    expect(
      (await windowSpawnedTabs(app)).filter((id) => id === agentTab || id === draftTab)
    ).toEqual([])
    await expect(page.getByText('The terminal could not start')).toHaveCount(0)
  } finally {
    await session.dispose(app)
    rmSync(dir, { recursive: true, force: true })
  }
}

/** The pane started again, once, and runs a live agent; on failure, says what the window shows. */
async function expectWokeOnce(
  slept: SleptTabs,
  name: 'agent' | 'draft',
  how: string
): Promise<void> {
  const tabId = name === 'agent' ? slept.agentTab : slept.draftTab
  const paneKey = name === 'agent' ? slept.agentPane : slept.draftPane
  await expect
    .poll(() => readLaunches(slept.log, paneKey).length, { timeout: 45_000 })
    .toBe(2)
    .catch(async (error: unknown) => {
      const seen = await paneStartState(slept.page, tabId, paneKey)
      throw new Error(`The slept ${name} tab never woke from ${how}: ${seen}`, { cause: error })
    })
  await expectLiveAgent(slept.page, tabId, paneKey, slept.input, `WOKE_${name.toUpperCase()}`)
  await slept.page.waitForTimeout(3_000)
  expect(readLaunches(slept.log, paneKey)).toHaveLength(2)
}

test('slept window agent and draft tabs each wake once, through main, when the sidebar wakes the workspace', async ({
  testRepoPath
}, testInfo) => {
  await withSleptWindowTabs(testRepoPath, testInfo, async (slept) => {
    await activateWorkspaceByClick(slept.page, slept.worktreeId)
    await ensureTerminalVisible(slept.page)
    for (const name of ['agent', 'draft'] as const) {
      await slept.page.evaluate(
        (id) => window.__store!.getState().setActiveTab(id),
        name === 'agent' ? slept.agentTab : slept.draftTab
      )
      await expectWokeOnce(slept, name, 'the sidebar wake')
    }
  })
})

test('a phone opening slept window agent and draft tabs wakes each once, through main', async ({
  testRepoPath
}, testInfo) => {
  await withSleptWindowTabs(testRepoPath, testInfo, async (slept) => {
    const phone = pairMobileClient(await createDesktopMobilePairingOffer(slept.page))
    try {
      for (const name of ['agent', 'draft'] as const) {
        await phoneOpensTab(
          phone,
          slept.worktreeId,
          name === 'agent' ? slept.agentTab : slept.draftTab
        )
        await expectWokeOnce(slept, name, 'a phone opening it')
      }
    } finally {
      phone.dispose()
    }
  })
})

const NEWER_PROTOCOL = PROTOCOL_VERSION + 1
const BANNER_TITLE = 'This terminal was opened in a newer version of Orca'

function readDaemonPid(userDataDir: string): number | null {
  const pidPath = getDaemonPidPath(path.join(userDataDir, 'daemon'))
  if (!existsSync(pidPath)) {
    return null
  }
  const parsed: unknown = JSON.parse(readFileSync(pidPath, 'utf8'))
  const pid = parsed && typeof parsed === 'object' && 'pid' in parsed ? parsed.pid : undefined
  return typeof pid === 'number' ? pid : null
}

/** A newer build's terminal service as this build sees one: a live process its PID record names. */
function startFakeNewerDaemon(userDataDir: string, scratch: string): ChildProcess {
  // Named so its command line reads as a terminal service, which main checks before stopping it.
  const entry = path.join(scratch, 'daemon-entry.mjs')
  writeFileSync(
    entry,
    [
      "import { createServer } from 'node:net'",
      "import { rmSync } from 'node:fs'",
      'const socketPath = process.argv[2]',
      'rmSync(socketPath, { force: true })',
      'createServer(() => {}).listen(socketPath)'
    ].join('\n')
  )
  const runtimeDir = path.join(userDataDir, 'daemon')
  const socketPath = getDaemonSocketPath(runtimeDir, NEWER_PROTOCOL)
  const tokenPath = getDaemonTokenPath(runtimeDir, NEWER_PROTOCOL)
  writeFileSync(tokenPath, 'newer-token', { mode: 0o600 })
  const child = spawn(process.execPath, [entry, socketPath, tokenPath], { stdio: 'ignore' })
  writeFileSync(
    getDaemonPidPath(runtimeDir, NEWER_PROTOCOL),
    JSON.stringify({ pid: child.pid, startedAtMs: Date.now() }),
    { mode: 0o600 }
  )
  return child
}

async function paneShowsHeldBanner(page: Page, tabId: string): Promise<boolean> {
  return page.evaluate(
    ({ id, title }) =>
      (window.__paneManagers?.get(id)?.getPanes?.() ?? []).some((pane) =>
        (pane.container.textContent ?? '').includes(title)
      ),
    { id: tabId, title: BANNER_TITLE }
  )
}

test("a held window agent tab's Reopen, after a newer terminal service, gets a live terminal from main", async ({
  testRepoPath
}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Main starts window tabs only on the layout-owner path')
  test.skip(process.platform === 'win32', 'The fake terminal service is a Unix socket')
  test.setTimeout(300_000)
  const dir = testInfo.outputPath()
  mkdirSync(dir, { recursive: true })
  const { agent, log, input } = writeFakeAgent(dir)
  const session = createRestartSession(testInfo, {
    PATH: [GOLDEN_STUB_DIR, process.env.PATH ?? ''].join(path.delimiter)
  })
  let app: ElectronApplication | undefined
  let fake: ChildProcess | undefined
  try {
    const first = await launchWithFakeCodex(session, testRepoPath, agent)
    const { worktreeId } = first
    const heldTab = await openTab(first.page, worktreeId, agentStartup(agent))
    await expect.poll(() => paneBinding(first.page, heldTab), { timeout: 30_000 }).not.toBeNull()
    const heldPane = (await paneBinding(first.page, heldTab))!.paneKey
    await expect.poll(() => readLaunches(log, heldPane).length, { timeout: 30_000 }).toBe(1)
    session.seedCodexResumeRollout('held-reopen-agent', testRepoPath)
    await reportResumableSession(first.page, worktreeId, heldPane, 'held-reopen-agent')

    // Quit beside a newer build: its terminals die with the service, and that build's service runs.
    const daemonPid = readDaemonPid(session.userDataDir)
    await session.close(first.app)
    if (daemonPid !== null && isPidAlive(daemonPid)) {
      process.kill(daemonPid, 'SIGKILL')
      await expect.poll(() => isPidAlive(daemonPid), { timeout: 15_000 }).toBe(false)
    }
    fake = startFakeNewerDaemon(session.userDataDir, dir)

    const second = await session.launch()
    app = second.app
    const { page } = second
    await waitForSessionReady(page)
    await switchToWorktree(page, worktreeId)
    await ensureTerminalVisible(page)
    await page.evaluate((id) => window.__store!.getState().setActiveTab(id), heldTab)
    await expect
      .poll(() => paneShowsHeldBanner(page, heldTab), {
        timeout: 90_000,
        message: 'The window tab never showed the held-pane banner'
      })
      .toBe(true)
    await installSpawnSpy(app)
    expect(readLaunches(log, heldPane)).toHaveLength(1)

    await page.getByRole('button', { name: 'Reopen terminal' }).click()
    await expect.poll(() => isPidAlive(fake!.pid!), { timeout: 20_000 }).toBe(false)
    await expect
      .poll(() => paneShowsHeldBanner(page, heldTab), {
        timeout: 60_000,
        message: 'The banner stayed after Reopen'
      })
      .toBe(false)
    await expect
      .poll(() => readLaunches(log, heldPane).length, {
        timeout: 45_000,
        message: 'Reopen never started the held window tab'
      })
      .toBe(2)
    await expectLiveAgent(page, heldTab, heldPane, input, 'HELD_REOPEN_LIVE')
    await page.waitForTimeout(3_000)
    expect(readLaunches(log, heldPane)).toHaveLength(2)
    expect((await windowSpawnedTabs(app)).filter((id) => id === heldTab)).toEqual([])
  } finally {
    if (fake?.pid && isPidAlive(fake.pid)) {
      fake.kill('SIGKILL')
    }
    await session.dispose(app)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a daemon restart after a window agent tab was started, viewed, opened on a phone and reloaded gives it a live terminal', async ({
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
  let phone: PairedMobileClient | undefined
  try {
    const launched = await launchWithFakeCodex(session, testRepoPath, agent)
    app = launched.app
    const { page, worktreeId } = launched
    await installSpawnSpy(app)
    const viewedTab = await openTab(page, worktreeId, agentStartup(agent))
    await expect.poll(() => paneBinding(page, viewedTab), { timeout: 30_000 }).not.toBeNull()
    const viewedPane = (await paneBinding(page, viewedTab))!.paneKey
    await expect.poll(() => readLaunches(log, viewedPane).length, { timeout: 30_000 }).toBe(1)
    await expectLiveAgent(page, viewedTab, viewedPane, input, 'VIEWED_BEFORE')

    // Every later start of the live pane (a phone open, the reloaded view's attach) answers with it.
    phone = pairMobileClient(await createDesktopMobilePairingOffer(page))
    await phoneOpensTab(phone, worktreeId, viewedTab)
    await page.reload()
    await waitForSessionReady(page)
    await switchToWorktree(page, worktreeId)
    await page.evaluate((id) => window.__store!.getState().setActiveTab(id), viewedTab)
    await expectLiveAgent(page, viewedTab, viewedPane, input, 'VIEWED_AFTER_RELOAD')
    expect(readLaunches(log, viewedPane)).toHaveLength(1)
    const firstPid = readLaunches(log, viewedPane)[0]!.pid

    await page.evaluate(() => window.api.pty.management.restart())
    await expect.poll(() => isPidAlive(firstPid), { timeout: 20_000 }).toBe(false)
    await expect
      .poll(() => readLaunches(log, viewedPane).length, {
        timeout: 45_000,
        message: 'The viewed window tab stayed dead after the daemon restart'
      })
      .toBe(2)
    await expectLiveAgent(page, viewedTab, viewedPane, input, 'AFTER_DAEMON_RESTART')
    await page.waitForTimeout(3_000)
    expect(readLaunches(log, viewedPane)).toHaveLength(2)
    expect((await windowSpawnedTabs(app)).filter((id) => id === viewedTab)).toEqual([])
    await expect(page.getByText('The terminal could not start')).toHaveCount(0)
  } finally {
    phone?.dispose()
    await session.dispose(app)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a repeated window create (tab_exists) leaves the pane startable: a fresh create joins it and a daemon restart starts it again', async ({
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
    const launched = await launchWithFakeCodex(session, testRepoPath, agent)
    app = launched.app
    const { page, worktreeId } = launched
    await installSpawnSpy(app)
    const tabId = `tab-exists-${crypto.randomUUID()}`
    const leafId = crypto.randomUUID()
    const paneKey = `${tabId}:${leafId}`
    const windowCreate = (): Promise<{ ok: boolean; result?: unknown }> =>
      page.evaluate(
        ({ wt, tab, leaf, command }) =>
          window.api.runtime.call({
            method: 'terminal.create',
            params: {
              worktree: `id:${wt}`,
              windowTab: true,
              tabId: tab,
              leafId: leaf,
              command,
              windowTabCreate: {
                type: 'createTerminalTab',
                workspace: wt,
                tabId: tab,
                leafId: leaf
              }
            }
          }),
        { wt: worktreeId, tab: tabId, leaf: leafId, command: agent }
      )

    const first = await windowCreate()
    expect(first.ok, JSON.stringify(first)).toBe(true)
    await expect.poll(() => readLaunches(log, paneKey).length, { timeout: 30_000 }).toBe(1)

    // The same create again (a window retrying it): main already wrote the tab, so it refuses it as
    // tab_exists or answers with the pane's live terminal; either way it runs nothing new.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the terminal.create RPC reply; a wrong shape fails the expects below.
    const firstPty = (first.result as { terminal?: { ptyId?: string } }).terminal?.ptyId
    const again = await windowCreate()
    expect(again.ok, JSON.stringify(again)).toBe(true)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the terminal.create RPC reply; a wrong shape fails the expects below.
    const againResult = again.result as { refused?: string; terminal?: { ptyId?: string } }
    if (againResult.refused === undefined) {
      expect(againResult.terminal?.ptyId).toBe(firstPty)
    } else {
      expect(againResult.refused).toBe('tab_exists')
    }
    await page.waitForTimeout(2_000)
    expect(readLaunches(log, paneKey)).toHaveLength(1)

    // A fresh create of that pane joins its live terminal.
    const fresh = await page.evaluate(
      ({ wt, tab, leaf }) =>
        window.api.runtime.call({
          method: 'terminal.create',
          params: { worktree: `id:${wt}`, tabId: tab, leafId: leaf, presentation: 'background' }
        }),
      { wt: worktreeId, tab: tabId, leaf: leafId }
    )
    expect(fresh.ok, JSON.stringify(fresh)).toBe(true)
    await expect.poll(() => tabIdsOf(page, worktreeId), { timeout: 30_000 }).toContain(tabId)
    await page.evaluate((id) => window.__store!.getState().setActiveTab(id), tabId)
    await expectLiveAgent(page, tabId, paneKey, input, 'TAB_EXISTS_LIVE')
    expect(readLaunches(log, paneKey)).toHaveLength(1)

    // Nothing spent the pane: a daemon restart gives it a live terminal again (a shell: the raw
    // create named no agent for the tab).
    const firstPid = readLaunches(log, paneKey)[0]!.pid
    await page.evaluate(() => window.api.pty.management.restart())
    await expect.poll(() => isPidAlive(firstPid), { timeout: 20_000 }).toBe(false)
    await expect
      .poll(
        async () => {
          const ptyId = (await paneBinding(page, tabId))?.ptyId
          if (ptyId) {
            await page.evaluate(
              (id) => window.api.pty.write(id, 'echo TAB_EXISTS_$((40+2))_OK\r', 'driving'),
              ptyId
            )
          }
          return getTerminalContent(page)
        },
        {
          timeout: 60_000,
          intervals: [2_000],
          message: 'The pane stayed dead after the daemon restart'
        }
      )
      .toContain('TAB_EXISTS_42_OK')
    expect(readLaunches(log, paneKey)).toHaveLength(1)
    expect((await windowSpawnedTabs(app)).filter((id) => id === tabId)).toEqual([])
    await expect(page.getByText('The terminal could not start')).toHaveCount(0)
  } finally {
    await session.dispose(app)
    rmSync(dir, { recursive: true, force: true })
  }
})

/** Polls a file a startup command writes; '' until it exists. */
const readIfExists = (file: string): string => (existsSync(file) ? readFileSync(file, 'utf8') : '')

test("main runs ui:createTerminal's startup command, and a project opened from a subfolder starts its first terminal there", async ({
  testRepoPath
}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Main starts window tabs only on the layout-owner path')
  test.skip(process.platform === 'win32', 'Uses POSIX shell commands')
  test.setTimeout(240_000)
  const dir = testInfo.outputPath()
  mkdirSync(dir, { recursive: true })
  const subfolder = path.join(testRepoPath, 'pkg-586-sub')
  mkdirSync(subfolder, { recursive: true })
  const commandOut = path.join(dir, 'command-cwd.txt')
  const session = createRestartSession(testInfo)
  let app: ElectronApplication | undefined
  try {
    const launched = await session.launch()
    app = launched.app
    const { page } = launched
    await waitForSessionReady(page)
    await installSpawnSpy(app)

    await test.step('a project added from a subfolder starts its first terminal in that subfolder', async () => {
      await page.evaluate(
        (folderPath) =>
          window.__store!.getState().openModal('confirm-add-project-from-folder', { folderPath }),
        subfolder
      )
      const dialog = page.getByRole('dialog')
      await expect(dialog).toBeVisible()
      await dialog.getByRole('button', { name: /^Add/ }).last().click()
      let worktreeId: string | null = null
      await expect
        .poll(
          async () => {
            worktreeId = await page.evaluate(() => window.__store!.getState().activeWorktreeId)
            return worktreeId ? (await tabIdsOf(page, worktreeId)).length : 0
          },
          { timeout: 30_000, message: 'Adding the project opened no first terminal' }
        )
        .toBeGreaterThan(0)
      const [firstTab] = await tabIdsOf(page, worktreeId!)
      await expect.poll(() => paneBinding(page, firstTab!), { timeout: 30_000 }).not.toBeNull()
      const marker = path.join(dir, 'first-terminal-cwd.txt')
      // Append: a retried write must not truncate the file while the last read runs.
      const firstLine = (): string => readIfExists(marker).split('\n')[0]!.trim()
      await expect
        .poll(
          async () => {
            const ptyId = (await paneBinding(page, firstTab!))?.ptyId
            if (ptyId) {
              await page.evaluate(
                ({ id, out }) => window.api.pty.write(id, `pwd -P >> '${out}'\r`, 'driving'),
                { id: ptyId, out: marker }
              )
            }
            return firstLine()
          },
          { timeout: 30_000, intervals: [2_000] }
        )
        .not.toBe('')
      expect(firstLine()).toBe(realPath(subfolder))
      expect((await windowSpawnedTabs(app!)).filter((id) => id === firstTab)).toEqual([])
    })

    await test.step("ui:createTerminal's command runs once, in its cwd, started by main", async () => {
      const worktreeId = await page.evaluate(() => window.__store!.getState().activeWorktreeId!)
      const before = await tabIdsOf(page, worktreeId)
      await app!.evaluate(
        ({ BrowserWindow }, payload) =>
          BrowserWindow.getAllWindows()[0]?.webContents.send('ui:createTerminal', payload),
        {
          worktreeId,
          command: `pwd -P >> '${commandOut}'`,
          cwd: subfolder,
          title: 'Startup command'
        }
      )
      await expect
        .poll(() => readIfExists(commandOut), {
          timeout: 30_000,
          message: "ui:createTerminal's startup command never ran"
        })
        .not.toBe('')
      await page.waitForTimeout(3_000)
      expect(readIfExists(commandOut).trim().split('\n')).toEqual([realPath(subfolder)])
      const created = (await tabIdsOf(page, worktreeId)).filter((id) => !before.includes(id))
      expect(created).toHaveLength(1)
      expect((await windowSpawnedTabs(app!)).filter((id) => id === created[0])).toEqual([])
    })
  } finally {
    await session.dispose(app)
    rmSync(subfolder, { recursive: true, force: true })
    rmSync(dir, { recursive: true, force: true })
  }
})

// macOS tmp dirs resolve through /private; pwd -P prints the resolved path.
const realPath = (target: string): string => realpathSync(target)

/** The fake agent, reporting its session to main's hook server as Codex does: main then holds its status row. */
function writeHookReportingAgent(dir: string, agent: string, sessionId: string): string {
  const reporting = path.join(dir, 'hook-reporting-agent.js')
  writeFileSync(
    reporting,
    `#!/usr/bin/env node
const env = process.env
if (process.argv[2] !== '--version' && env.ORCA_AGENT_HOOK_PORT && env.ORCA_PANE_KEY) {
  const post = (event) =>
    fetch('http://127.0.0.1:' + env.ORCA_AGENT_HOOK_PORT + '/hook/codex', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Orca-Agent-Hook-Token': env.ORCA_AGENT_HOOK_TOKEN || '',
        'X-Orca-Pane-Key': env.ORCA_PANE_KEY,
        'X-Orca-Tab-Id': env.ORCA_TAB_ID || '',
        'X-Orca-Worktree-Id': env.ORCA_WORKTREE_ID || '',
        'X-Orca-Launch-Token': env.ORCA_AGENT_LAUNCH_TOKEN || '',
        'X-Orca-Agent-Hook-Env': env.ORCA_AGENT_HOOK_ENV || '',
        'X-Orca-Agent-Hook-Version': env.ORCA_AGENT_HOOK_VERSION || ''
      },
      body: JSON.stringify({ hook_event_name: event, session_id: ${JSON.stringify(sessionId)}, cwd: process.cwd() })
    }).catch(() => {})
  void post('SessionStart').then(() => post('Stop'))
}
require(${JSON.stringify(agent)})
`
  )
  chmodSync(reporting, 0o755)
  return reporting
}

test('an Agent Sleep of a window agent tab, woken by a terminal send to its handle, starts once through main', async ({
  testRepoPath
}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Main starts window tabs only on the layout-owner path')
  test.skip(process.platform === 'win32', 'Uses POSIX node scripts as the agent')
  test.setTimeout(240_000)
  const dir = testInfo.outputPath()
  const { agent, log } = writeFakeAgent(dir)
  const reporting = writeHookReportingAgent(dir, agent, 'agent-sleep-session')
  const session = createRestartSession(testInfo, {
    PATH: [GOLDEN_STUB_DIR, process.env.PATH ?? ''].join(path.delimiter)
  })
  let app: ElectronApplication | undefined
  try {
    const launched = await launchWithFakeCodex(session, testRepoPath, reporting)
    app = launched.app
    const { page, worktreeId } = launched
    await installSpawnSpy(app)
    const agentTab = await openTab(page, worktreeId, agentStartup(reporting))
    await expect.poll(() => paneBinding(page, agentTab), { timeout: 30_000 }).not.toBeNull()
    const { paneKey, ptyId } = (await paneBinding(page, agentTab))!
    await expect.poll(() => readLaunches(log, paneKey).length, { timeout: 30_000 }).toBe(1)
    // Main holds the agent's status row from its own hook, not the window's.
    await expect
      .poll(
        () =>
          page.evaluate(
            (key) => window.__store!.getState().agentStatusByPaneKey.get(key)?.state ?? null,
            paneKey
          ),
        { timeout: 30_000 }
      )
      .toBe('done')

    type Listed = { result?: { terminals?: { handle: string; tabId?: string }[] } }
    const listed = await page.evaluate(
      (id) =>
        window.api.runtime.call({ method: 'terminal.list', params: { worktree: `id:${id}` } }),
      worktreeId
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the terminal.list RPC reply; a wrong shape fails the expects below.
    const handle = (listed as Listed).result?.terminals?.find((t) => t.tabId === agentTab)?.handle
    expect(handle).toBeDefined()

    // Agent Sleep: main stops just this agent, keeping its history to resume.
    const slept = await page.evaluate(
      ({ id, pty }) =>
        window.api.runtime.call({
          method: 'terminal.stopExact',
          params: {
            worktree: `id:${id}`,
            expectedPtyIds: [pty],
            keepHistory: true,
            targetOnly: true
          }
        }),
      { id: worktreeId, pty: ptyId }
    )
    expect(JSON.stringify(slept)).toContain(ptyId)
    await expect
      .poll(() => isPidAlive(readLaunches(log, paneKey)[0]!.pid), { timeout: 30_000 })
      .toBe(false)

    // A send to its handle wakes it in place: one new start, by main, under the same pane.
    const sent = await page.evaluate(
      (terminal) =>
        window.api.runtime.call({
          method: 'terminal.send',
          params: { terminal, text: 'AGENT_SLEEP_WAKE', enter: false }
        }),
      handle!
    )
    expect(JSON.stringify(sent)).not.toContain('"ok":false')
    await expect.poll(() => readLaunches(log, paneKey).length, { timeout: 60_000 }).toBe(2)
    await page.waitForTimeout(3_000)
    expect(readLaunches(log, paneKey)).toHaveLength(2)
    expect((await windowSpawnedTabs(app)).filter((id) => id === agentTab)).toEqual([])
  } finally {
    await session.dispose(app)
    rmSync(dir, { recursive: true, force: true })
  }
})
