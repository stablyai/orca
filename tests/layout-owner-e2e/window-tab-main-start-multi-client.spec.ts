// Switch-on E2E coverage for multi-client interaction on main-started window tabs (PR #51934):
// two desktop windows on one workspace and a phone client opening live, planning, exited, and
// create-gap tabs.
import { readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import type { ElectronApplication } from '@stablyai/playwright-test'
import type { RuntimeMobileSessionTabsResult } from '../../src/shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeTerminalListResult } from '../../src/shared/terminal/runtime/runtime-terminal-contracts'
import { expect, test } from './helpers/orca-app'
import { attachRepoAndOpenTerminal, createRestartSession } from './helpers/orca-restart'
import { waitForSessionReady } from './helpers/store'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'
import {
  createDesktopMobilePairingOffer,
  launchPairedElectronClient,
  type PairedElectronClient
} from './helpers/paired-electron-client'
import { pairMobileClient, type PairedMobileClient } from './helpers/paired-mobile-client'
import {
  GOLDEN_STUB_DIR,
  delayWindowTabTerminalCreate,
  installSpawnSpy,
  leafPaneKey,
  openTab,
  paneBinding,
  readLaunches,
  tabIdsOf,
  writeExitingAgent,
  writeFakeAgent,
  writeSlowVersionAgent
} from './helpers/window-tab-main-start-harness'

async function showServerWorkspace(
  client: PairedElectronClient,
  worktreeId: string
): Promise<void> {
  await expect
    .poll(
      () =>
        client.page.evaluate(
          ({ environmentId, wt }) => {
            const state = window.__store!.getState()
            if (state.activeWorktreeId !== wt) {
              state.setActiveView('terminal')
              state.setActiveWorktree(wt, `runtime:${environmentId}`)
            }
            return window.__isFrameDrawnServerWorkspaceE2E?.(environmentId, wt) === true
          },
          { environmentId: client.environmentId, wt: worktreeId }
        ),
      { timeout: 90_000, message: "The windowed server's workspace never drew from frames" }
    )
    .toBe(true)
}

test('two desktop windows on one workspace and a phone client opening a live or planning tab share one start with its startup intact', async ({
  testRepoPath
}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Main starts window tabs only on the layout-owner path')
  test.skip(process.platform === 'win32', 'Uses POSIX scripts as the agent')
  test.setTimeout(360_000)
  const dir = testInfo.outputPath()
  const { agent, log, input } = writeFakeAgent(dir)
  const slowVersion = writeSlowVersionAgent(dir, agent, 3.5)
  const session = createRestartSession(testInfo, {
    PATH: [GOLDEN_STUB_DIR, process.env.PATH ?? ''].join(path.delimiter),
    ORCA_SERVER_LAYOUT_OWNER: 'main'
  })
  let hostApp: ElectronApplication | undefined
  let pairedDesktop: PairedElectronClient | undefined
  let phone: PairedMobileClient | undefined
  try {
    const launched = await session.launch()
    hostApp = launched.app
    const hostPage = launched.page
    await waitForSessionReady(hostPage)
    const worktreeId = await attachRepoAndOpenTerminal(hostPage, testRepoPath)
    await hostPage.evaluate(
      ({ command, slow }) =>
        window.__store!.getState().updateSettings({
          agentCmdOverrides: { codex: command, autohand: command, opencode: slow },
          agentDefaultArgs: { codex: '', autohand: '', opencode: '' }
        }),
      { command: agent, slow: slowVersion }
    )
    await expect.poll(() => tabIdsOf(hostPage, worktreeId), { timeout: 30_000 }).toHaveLength(1)
    await installSpawnSpy(hostApp)

    const desktopOffer = await hostPage.evaluate(() =>
      window.api.mobile.getRuntimePairingUrl({ address: '127.0.0.1', reach: 'this-computer' })
    )
    if (!desktopOffer.available || !desktopOffer.pairingUrl) {
      throw new Error('Host desktop did not mint a desktop runtime pairing offer')
    }
    const mobileOffer = await createDesktopMobilePairingOffer(hostPage)
    phone = pairMobileClient(mobileOffer)
    pairedDesktop = await launchPairedElectronClient(
      { pairingUrl: desktopOffer.pairingUrl },
      testInfo,
      'second-window'
    )
    await showServerWorkspace(pairedDesktop, worktreeId)

    // 1. Live agent+draft tab opened on host while second window is viewing the same workspace.
    const sharedTab = await openTab(hostPage, worktreeId, {
      launchAgent: 'autohand',
      pendingStartup: {
        command: agent,
        launchConfig: { agentCommand: agent, agentArgs: '', agentEnv: {} },
        launchAgent: 'autohand',
        launchToken: 'shared-window-token',
        draftPrompt: 'SHARED_WINDOW_DRAFT'
      }
    })
    await expect.poll(() => paneBinding(hostPage, sharedTab), { timeout: 30_000 }).not.toBeNull()
    const sharedBinding = (await paneBinding(hostPage, sharedTab))!
    await expect
      .poll(() => readLaunches(log, sharedBinding.paneKey).length, { timeout: 30_000 })
      .toBe(1)
    await expect
      .poll(() => readFileSync(input, 'utf8'), { timeout: 30_000 })
      .toContain('SHARED_WINDOW_DRAFT')

    const mirroredSharedTab = `web-terminal-${sharedTab}`
    await expect
      .poll(() => tabIdsOf(pairedDesktop!.page, worktreeId), { timeout: 30_000 })
      .toContain(mirroredSharedTab)
    await pairedDesktop.page.evaluate(
      (id) => window.__store!.getState().setActiveTab(id),
      mirroredSharedTab
    )

    const listedLive = await phone.call<RuntimeMobileSessionTabsResult>('session.tabs.list', {
      worktree: `id:${worktreeId}`
    })
    const liveSurface = listedLive.tabs.find(
      (tab) => tab.type === 'terminal' && tab.parentTabId === sharedTab
    )
    expect(liveSurface).toBeDefined()
    const activatedLive = await phone.request('session.tabs.activate', {
      worktree: `id:${worktreeId}`,
      tabId: liveSurface!.id,
      notifyClients: false,
      navigation: 'caller',
      intent: 'user'
    })
    expect(activatedLive.ok).toBe(true)
    const phoneTerminals = await phone.call<RuntimeTerminalListResult>('terminal.list', {
      worktree: `id:${worktreeId}`
    })
    expect(phoneTerminals.terminals.filter((t) => t.tabId === sharedTab)).toHaveLength(1)

    // 2. Slow-planning model tab opened on host while second window watches and phone joins.
    const slowSharedTab = await openTab(hostPage, worktreeId, {
      launchAgent: 'opencode',
      pendingStartup: {
        launchAgent: 'opencode',
        sessionOptions: { model: 'test/fake-model' }
      }
    })
    const slowSharedPane = await leafPaneKey(hostPage, slowSharedTab)
    await expect
      .poll(
        () =>
          hostPage.evaluate(
            (key) => window.__store!.getState().terminalPaneStartsByPaneKey[key]?.status ?? null,
            slowSharedPane
          ),
        { timeout: 15_000 }
      )
      .toBe('starting')
    await expect
      .poll(
        async () => {
          const listed = await phone!.call<RuntimeMobileSessionTabsResult>('session.tabs.list', {
            worktree: `id:${worktreeId}`
          })
          return listed.tabs.find(
            (tab) => tab.type === 'terminal' && tab.parentTabId === slowSharedTab
          )
        },
        { timeout: 15_000 }
      )
      .toBeDefined()
    const listedSlow = await phone.call<RuntimeMobileSessionTabsResult>('session.tabs.list', {
      worktree: `id:${worktreeId}`
    })
    const slowSurface = listedSlow.tabs.find(
      (tab) => tab.type === 'terminal' && tab.parentTabId === slowSharedTab
    )!
    const phoneSlowActivate = phone.request('session.tabs.activate', {
      worktree: `id:${worktreeId}`,
      tabId: slowSurface.id,
      notifyClients: false,
      navigation: 'caller',
      intent: 'user'
    })
    await expect.poll(() => readLaunches(log, slowSharedPane).length, { timeout: 60_000 }).toBe(1)
    await expect
      .poll(() => paneBinding(hostPage, slowSharedTab), { timeout: 30_000 })
      .not.toBeNull()
    await phoneSlowActivate

    await hostPage.waitForTimeout(3_000)
    expect(readLaunches(log, sharedBinding.paneKey)).toHaveLength(1)
    expect(readLaunches(log, slowSharedPane)).toHaveLength(1)
    expect(readLaunches(log, slowSharedPane)[0]!.argv.join(' ')).toContain('test/fake-model')
    expect(readFileSync(input, 'utf8').split('SHARED_WINDOW_DRAFT').length - 1).toBe(1)
  } finally {
    phone?.dispose()
    await pairedDesktop?.dispose()
    await session.dispose(hostApp)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a phone client opening an exited main-started tab does not re-run its command', async ({
  testRepoPath
}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Main starts window tabs only on the layout-owner path')
  test.skip(process.platform === 'win32', 'Uses POSIX scripts as the agent')
  test.setTimeout(180_000)
  const dir = testInfo.outputPath()
  const { agent, log } = writeFakeAgent(dir)
  const exiting = writeExitingAgent(dir, log)
  const session = createRestartSession(testInfo, {
    PATH: [GOLDEN_STUB_DIR, process.env.PATH ?? ''].join(path.delimiter),
    ORCA_SERVER_LAYOUT_OWNER: 'main'
  })
  let hostApp: ElectronApplication | undefined
  let phone: PairedMobileClient | undefined
  try {
    const launched = await session.launch()
    hostApp = launched.app
    const hostPage = launched.page
    await waitForSessionReady(hostPage)
    const worktreeId = await attachRepoAndOpenTerminal(hostPage, testRepoPath)
    await hostPage.evaluate(
      (command) =>
        window.__store!.getState().updateSettings({
          agentCmdOverrides: { autohand: command },
          agentDefaultArgs: { autohand: '' }
        }),
      agent
    )
    await expect.poll(() => tabIdsOf(hostPage, worktreeId), { timeout: 30_000 }).toHaveLength(1)
    const mobileOffer = await createDesktopMobilePairingOffer(hostPage)
    phone = pairMobileClient(mobileOffer)

    const exitedTab = await openTab(
      hostPage,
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
    const exitedPane = await leafPaneKey(hostPage, exitedTab)
    await expect.poll(() => readLaunches(log, exitedPane).length, { timeout: 30_000 }).toBe(1)
    await hostPage.waitForTimeout(1_500)

    const listedExited = await phone.call<RuntimeMobileSessionTabsResult>('session.tabs.list', {
      worktree: `id:${worktreeId}`
    })
    const exitedSurface = listedExited.tabs.find(
      (tab) => tab.type === 'terminal' && tab.parentTabId === exitedTab
    )
    expect(exitedSurface).toBeDefined()
    await phone.request('session.tabs.activate', {
      worktree: `id:${worktreeId}`,
      tabId: exitedSurface!.id,
      notifyClients: false,
      navigation: 'caller',
      intent: 'user'
    })

    await hostPage.waitForTimeout(3_000)
    expect(readLaunches(log, exitedPane)).toHaveLength(1)
  } finally {
    phone?.dispose()
    await session.dispose(hostApp)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a phone activating a new window tab during the createTerminalTab-to-terminal.create gap does not steal its startup', async ({
  testRepoPath
}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Main starts window tabs only on the layout-owner path')
  test.skip(process.platform === 'win32', 'Uses POSIX scripts as the agent')
  test.setTimeout(180_000)
  const dir = testInfo.outputPath()
  const { agent, log } = writeFakeAgent(dir)
  const session = createRestartSession(testInfo, {
    PATH: [GOLDEN_STUB_DIR, process.env.PATH ?? ''].join(path.delimiter),
    ORCA_SERVER_LAYOUT_OWNER: 'main'
  })
  let hostApp: ElectronApplication | undefined
  let phone: PairedMobileClient | undefined
  try {
    const launched = await session.launch()
    hostApp = launched.app
    const hostPage = launched.page
    await waitForSessionReady(hostPage)
    const worktreeId = await attachRepoAndOpenTerminal(hostPage, testRepoPath)
    await hostPage.evaluate(
      (command) =>
        window.__store!.getState().updateSettings({
          agentCmdOverrides: { opencode: command },
          agentDefaultArgs: { opencode: '' }
        }),
      agent
    )
    await expect.poll(() => tabIdsOf(hostPage, worktreeId), { timeout: 30_000 }).toHaveLength(1)
    const mobileOffer = await createDesktopMobilePairingOffer(hostPage)
    phone = pairMobileClient(mobileOffer)

    const gapPrefix = 'gap-race-'
    await delayWindowTabTerminalCreate(hostApp, gapPrefix, 800)

    const gapTab = await openTab(hostPage, worktreeId, {
      id: `${gapPrefix}${crypto.randomUUID()}`,
      launchAgent: 'opencode',
      pendingStartup: {
        launchAgent: 'opencode',
        sessionOptions: { model: 'test/fake-model' }
      }
    })
    const gapPane = await leafPaneKey(hostPage, gapTab)
    await expect
      .poll(
        async () => {
          const listed = await phone!.call<RuntimeMobileSessionTabsResult>('session.tabs.list', {
            worktree: `id:${worktreeId}`
          })
          return listed.tabs.find((tab) => tab.type === 'terminal' && tab.parentTabId === gapTab)
        },
        { timeout: 15_000 }
      )
      .toBeDefined()
    const listedGap = await phone.call<RuntimeMobileSessionTabsResult>('session.tabs.list', {
      worktree: `id:${worktreeId}`
    })
    const gapSurface = listedGap.tabs.find(
      (tab) => tab.type === 'terminal' && tab.parentTabId === gapTab
    )!
    await phone.request('session.tabs.activate', {
      worktree: `id:${worktreeId}`,
      tabId: gapSurface.id,
      notifyClients: false,
      navigation: 'caller',
      intent: 'user'
    })

    await expect.poll(() => readLaunches(log, gapPane).length, { timeout: 30_000 }).toBe(1)
    await hostPage.waitForTimeout(2_000)
    expect(readLaunches(log, gapPane)).toHaveLength(1)
    expect(readLaunches(log, gapPane)[0]!.argv.join(' ')).toContain('test/fake-model')
  } finally {
    phone?.dispose()
    await session.dispose(hostApp)
    rmSync(dir, { recursive: true, force: true })
  }
})
