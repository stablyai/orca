import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import type { SleepingAgentSessionRecord } from '../../../../src/shared/agent-session/lifecycle/agent-session-resume'
import { MAIN_WINDOW_KEY } from '../../../../src/shared/window-ownership/window-claims'
import {
  LEAF_A,
  LEAF_B,
  REPO,
  TAB_ID,
  WORKTREE_ID,
  setupMainOwnedWorkspace
} from '../../../../src/main/runtime/terminal/layout/main-owned-workspace-runtime-fixture'
import { makePaneKey } from '../../../../src/shared/workspace-layout/stable-pane-id'
import { useAppStore } from '@/store/index'
import { openWorkspaceLayoutFrameSync } from '@/runtime/workspace-layout/frames/workspace-layout-frame-sync'
import { followSleepingRecordsInLayoutOwner } from '@/runtime/workspace-layout/sleep-records/sleeping-records-to-layout-owner'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import { resumeSleepingAgentSessionsForWorktree } from '@/lib/agent-session/resume/resume-sleeping-agent-session'
import type { ConnectPanePtySession } from '@/components/terminal-pane/pty-connection/connect-pane-pty-session'
import { bindStartFreshSpawn } from '@/components/terminal-pane/pty-connection/spawn/fresh-spawn-start'
import { installSpawnDeferredSleep } from '@/components/terminal-pane/pty-connection/spawn/spawn-deferred-sleep'
import { installSavedResumeStartupCancellation } from '@/components/terminal-pane/pty-connection/startup/saved-resume-startup-cancellation'
import { captureTerminalLaunchContext } from '@/components/terminal-pane/pty-connection/startup/terminal-launch-result-policy'

vi.mock('@/store/index', async () => {
  const { createTestStore } = await import('@/store/testing/app-store-test-fixture')
  return { useAppStore: createTestStore() }
})
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', () => ({
  subscribeRuntimeLayout: () => ({ close() {} })
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply(await original())
)

const NOW = 1_750_000_000_000
const LISTED = `${TAB_ID}:${LEAF_A}`
const LISTED_LEGACY = `${TAB_ID}:7`
const LIVE = `33333333-3333-4333-8333-333333333333:${LEAF_A}`
const QUIT = `44444444-4444-4444-8444-444444444444:${LEAF_B}`

function working(
  paneKey: string,
  origin: 'live' | 'quit',
  worktreeId = WORKTREE_ID
): SleepingAgentSessionRecord {
  return {
    paneKey,
    worktreeId,
    agent: 'claude',
    providerSession: { key: 'session_id', id: `conversation-${paneKey}` },
    prompt: 'keep going',
    state: 'working',
    origin,
    capturedAt: NOW,
    updatedAt: NOW - 1000
  }
}

async function openWorkspaceWith(
  records: SleepingAgentSessionRecord[],
  worktreeConnectionId?: string
) {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  const main = await setupMainOwnedWorkspace()
  const saved = Object.fromEntries(records.map((record) => [record.paneKey, record]))
  main.setSession({ ...main.session(), sleepingAgentSessionsByPaneKey: saved })
  useAppStore.setState({
    repos: [worktreeConnectionId ? { ...REPO, connectionId: worktreeConnectionId } : REPO],
    groupsByWorktree: { [WORKTREE_ID]: [] },
    sshConnectionStates: new Map(
      worktreeConnectionId
        ? [
            [
              worktreeConnectionId,
              {
                targetId: worktreeConnectionId,
                status: 'connected',
                error: null,
                reconnectAttempt: 0
              }
            ]
          ]
        : []
    ),
    sleepingAgentSessionsByPaneKey: saved
  })
  const sync = openWorkspaceLayoutFrameSync(useAppStore)
  onTestFinished(() => sync.close())
  sync.start()
  const sub = main.runtime.subscribeWorkspaceLayoutsForWindow(MAIN_WINDOW_KEY, (event) =>
    sync.receive(event)
  )
  onTestFinished(sub.unsubscribe)
  sync.receive({ type: 'snapshot', workspaces: sub.snapshot, seq: sub.seq, epoch: sub.epoch })
  await Promise.resolve()
  followSleepingRecordsInLayoutOwner()
  const edits: Promise<void>[] = []
  vi.stubGlobal('window', {
    api: {
      pty: { declarePendingPaneSerializer: async () => null },
      worktrees: {
        retireStrandedSleepRecords: (args: { worktreeId: string; paneKeys: string[] }) => {
          const edit = main.runtime.retireStrandedSleepRecords(args.worktreeId, args.paneKeys)
          edits.push(edit)
          return edit
        }
      }
    }
  })
  return {
    ...main,
    edits,
    savedKeys: () => Object.keys(main.session().sleepingAgentSessionsByPaneKey ?? {})
  }
}

/** A fresh tab's pane with the real start, refusal and deferral code; only the host's answer is supplied. */
function freshPane(
  tabId: string,
  connect: (pane: ConnectPanePtySession) => Promise<unknown>,
  worktreeConnectionId: string | null = null
): ConnectPanePtySession {
  const { pendingStartupByTabId, terminalLayoutsByTabId, automaticAgentResumeClaimsByTabId } =
    useAppStore.getState()
  const leafId = terminalLayoutsByTabId[tabId]?.activeLeafId ?? ''
  const nothing = (): void => {}
  const fields = {
    cacheKey: makePaneKey(tabId, leafId),
    pendingSpawnKey: makePaneKey(tabId, leafId),
    paneStartup: pendingStartupByTabId[tabId],
    savedStartupAutomaticClaim: automaticAgentResumeClaimsByTabId[tabId],
    tabGeneration: 0,
    transportStreamGeneration: 0,
    runtimeEnvironmentId: null,
    worktreeConnectionId,
    executionHostId: 'local',
    waitTeardowns: [],
    deps: { tabId, worktreeId: WORKTREE_ID, isVisibleRef: { current: true } },
    pane: { id: 1, leafId, terminal: { cols: 80, rows: 24 } },
    manager: { getActivePane: () => null },
    transport: {
      getPtyId: () => null,
      ownsRecovery: () => true,
      connect: () => connect(pane)
    },
    captureTransportOutputCallbacks: () => ({
      generation: 0,
      launchContext: captureTerminalLaunchContext(pane, pane.paneStartup),
      callbacks: { onError: nothing }
    }),
    clearPaneMode2031State: nothing,
    clearHiddenOutputRestoreState: nothing,
    resetFreshSpawnFollowOutput: nothing,
    groundInputModesForNewProcess: nothing,
    prepareFreshShellViewportForSpawn: nothing,
    shouldDeclareHiddenAtSpawn: () => false,
    finishReattachLiveDataDeferral: nothing,
    clearRegisteredStartupLaunchConfig: nothing,
    registerEffectiveLaunchConfig: nothing,
    noteBoundProcessIncarnation: nothing,
    handleReattachResult: async () => true,
    keepResumeRecordAfterColdRestoreSpawn: nothing,
    showSessionRestoredBanner: nothing,
    reconcilePtySizeAfterSpawn: nothing,
    registerPaneSerializerFor: nothing,
    settlePaneAttachAttempt: nothing,
    neutralTerminalTitle: () => 'Terminal'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a start reads only these fields.
  const pane = fields as unknown as ConnectPanePtySession
  bindStartFreshSpawn(pane)
  installSavedResumeStartupCancellation(pane)
  installSpawnDeferredSleep(pane)
  return pane
}

function reopenInFreshTabs(): string[] {
  const tabIds: string[] = []
  resumeSleepingAgentSessionsForWorktree(WORKTREE_ID, {
    suppressNavigation: true,
    onSessionLaunched: (tabId) => tabIds.push(tabId)
  })
  return tabIds
}

async function settled(edits: Promise<void>[]): Promise<void> {
  await layoutApplyTestTransport.settle()
  await Promise.all(edits)
}

afterEach(async () => {
  await layoutApplyTestTransport.settle()
  layoutApplyTestTransport.reset()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

type OpenedWorkspace = Awaited<ReturnType<typeof openWorkspaceWith>>

async function deliverTabAndRecordToMain(main: OpenedWorkspace, tabId: string): Promise<void> {
  const inTab = { workspace: WORKTREE_ID, tabId }
  for (const { leafId } of layoutApplyTestTransport.sentOfType('createTerminalTab')) {
    await main.runtime.applyLayoutCommand({ type: 'createTerminalTab', ...inTab, leafId })
  }
  for (const { records, recordOnly } of layoutApplyTestTransport.sentOfType('sleep')) {
    await main.runtime.applyLayoutCommand({ type: 'sleep', ...inTab, records, recordOnly })
  }
}

it('drops the records of reopened agents from main in one edit once their starts are answered', async () => {
  const main = await openWorkspaceWith([working(LIVE, 'live'), working(QUIT, 'quit')])
  const tabIds = reopenInFreshTabs()
  await settled(main.edits)
  expect(main.savedKeys()).toEqual([LIVE, QUIT])

  await Promise.all(
    tabIds.map((tabId) => freshPane(tabId, async () => ({ id: `pty-${tabId}` })).startFreshSpawn())
  )
  await settled(main.edits)

  expect(main.savedKeys()).toEqual([])
  expect(main.edits).toHaveLength(1)
})

it('keeps the record in main when the start fails', async () => {
  const main = await openWorkspaceWith([working(LIVE, 'live')])
  const [tabId = ''] = reopenInFreshTabs()

  await freshPane(tabId, async () => {
    throw new Error('spawn failed')
  }).startFreshSpawn()
  await settled(main.edits)

  expect(main.savedKeys()).toEqual([LIVE])
})

it('keeps the record when its resume cannot be judged, even after the shell tab is closed', async () => {
  const record = working(LIVE, 'live')
  const main = await openWorkspaceWith([record])
  const [tabId = ''] = reopenInFreshTabs()

  await freshPane(tabId, async () => ({
    id: 'pty-shell',
    agentResumeRefused: 'unverifiable',
    agentResumeUnavailable: true
  })).startFreshSpawn()
  useAppStore.getState().closeTab(tabId)
  await settled(main.edits)

  expect(main.savedKeys()).toEqual([LIVE])
  expect(useAppStore.getState().sleepingAgentSessionsByPaneKey).toEqual({ [LIVE]: record })
})

it('drops the record when a chat already continues its conversation', async () => {
  const main = await openWorkspaceWith([working(LIVE, 'live')])
  const [tabId = ''] = reopenInFreshTabs()

  await freshPane(tabId, async () => ({
    id: 'pty-shell',
    agentResumeRefused: 'chat-home',
    agentResumeUnavailable: true
  })).startFreshSpawn()
  await settled(main.edits)

  expect(main.savedKeys()).toEqual([])
})

it('drops the record when the user closes the fresh tab before its start is answered', async () => {
  const main = await openWorkspaceWith([working(LIVE, 'live')])
  const [tabId = ''] = reopenInFreshTabs()

  useAppStore.getState().closeTab(tabId)
  await settled(main.edits)

  expect(main.savedKeys()).toEqual([])
})

it('drops the record when a phone closes the fresh tab before its start is answered', async () => {
  const main = await openWorkspaceWith([working(LIVE, 'live')])
  const [tabId = ''] = reopenInFreshTabs()
  await settled(main.edits)
  const inTab = { workspace: WORKTREE_ID, tabId }
  for (const { leafId } of layoutApplyTestTransport.sentOfType('createTerminalTab')) {
    await main.runtime.applyLayoutCommand({ type: 'createTerminalTab', ...inTab, leafId })
  }

  await main.runtime.applyLayoutCommand({
    type: 'closeTabs',
    workspace: WORKTREE_ID,
    tabIds: [tabId],
    recordClose: 'user'
  })
  await layoutApplyTestTransport.settle()
  await settled(main.edits)

  expect(main.savedKeys()).toEqual([])
})

it('keeps saved records whose tab main still lists or that name another workspace', async () => {
  const main = await openWorkspaceWith([
    working(LISTED, 'live'),
    working(LISTED_LEGACY, 'live'),
    working(LIVE, 'live', 'repo-1::/other')
  ])

  await main.runtime.retireStrandedSleepRecords(WORKTREE_ID, [LISTED, LISTED_LEGACY, LIVE])

  expect(main.savedKeys().toSorted()).toEqual([LISTED, LISTED_LEGACY, LIVE].toSorted())
})

it('saves the record under the fresh tab when the host defers its start', async () => {
  const main = await openWorkspaceWith([working(LIVE, 'live')])
  const [tabId = ''] = reopenInFreshTabs()
  const pane = freshPane(tabId, async (starting) => {
    starting.pendingSpawnDeferral = 'paused'
  })
  await pane.startFreshSpawn()
  onTestFinished(() => pane.disposeSpawnDeferral())
  await settled(main.edits)
  const paneKey = pane.cacheKey
  await deliverTabAndRecordToMain(main, tabId)

  expect(main.savedKeys()).toEqual([paneKey])
  expect(main.session().sleepingAgentSessionsByPaneKey?.[paneKey]).toMatchObject({
    providerSession: { key: 'session_id', id: `conversation-${LIVE}` },
    state: 'working',
    origin: 'quit'
  })
})

it.each([{ isReattach: false }, { isReattach: true }])(
  'holds a started SSH agent under its fresh pane until that tab closes ($isReattach)',
  async ({ isReattach }) => {
    const main = await openWorkspaceWith([working(LIVE, 'live')], 'ssh-1')
    const [tabId = ''] = reopenInFreshTabs()
    const id = 'ssh:ssh-1@@pty-1'
    const pane = freshPane(tabId, async () => ({ id, isReattach }), 'ssh-1')
    await pane.startFreshSpawn()
    await settled(main.edits)
    await deliverTabAndRecordToMain(main, tabId)

    expect(main.savedKeys()).toEqual([pane.cacheKey])
    expect(main.session().sleepingAgentSessionsByPaneKey?.[pane.cacheKey]).toMatchObject({
      providerSession: { key: 'session_id', id: `conversation-${LIVE}` },
      connectionId: 'ssh-1'
    })

    useAppStore.getState().consumeTabStartupCommand(tabId)
    useAppStore.getState().updateTabPtyId(tabId, id)
    expect(reopenInFreshTabs()).toEqual([])
    await settled(main.edits)
    expect(layoutApplyTestTransport.sentOfType('wake')).toEqual([])

    await main.runtime.applyLayoutCommand({
      type: 'closeTabs',
      workspace: WORKTREE_ID,
      tabIds: [tabId],
      recordClose: 'user'
    })
    expect(main.savedKeys()).toEqual([])
  }
)
