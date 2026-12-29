import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { MAIN_WINDOW_KEY } from '../../../../src/shared/window-ownership/window-claims'
import {
  LEAF_A,
  PTY_A,
  TAB_ID,
  WORKTREE_ID,
  REPO,
  setupMainOwnedWorkspace
} from '../../../../src/main/runtime/terminal/layout/main-owned-workspace-runtime-fixture'
import { useAppStore } from '@/store/index'
import { openWorkspaceLayoutFrameSync } from '@/runtime/workspace-layout/frames/workspace-layout-frame-sync'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import { resumeSleepingAgentSessionsForWorktree } from '@/lib/agent-session/resume/resume-sleeping-agent-session'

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

afterEach(async () => {
  await layoutApplyTestTransport.settle()
  layoutApplyTestTransport.reset()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.restoreAllMocks()
})

it('delivers a close for an already removed tab without reconnecting the window', async () => {
  const now = 1_750_000_000_000
  vi.spyOn(Date, 'now').mockReturnValue(now)
  const { runtime, session } = await setupMainOwnedWorkspace()
  useAppStore.setState({ repos: [REPO], groupsByWorktree: { [WORKTREE_ID]: [] } })
  const sync = openWorkspaceLayoutFrameSync(useAppStore)
  onTestFinished(() => sync.close())
  sync.start()
  const positions: number[] = []
  const sub = runtime.parts.layout.subscribeWorkspaceLayoutsForWindow(MAIN_WINDOW_KEY, (event) => {
    if (event.type === 'records') {
      positions.push(event.seq)
    }
    sync.receive(event)
  })
  onTestFinished(sub.unsubscribe)
  sync.receive({ type: 'snapshot', workspaces: sub.snapshot, seq: sub.seq, epoch: sub.epoch })
  await Promise.resolve()
  const paneKey = `${TAB_ID}:${LEAF_A}`
  const working = (updatedAt: number) =>
    useAppStore
      .getState()
      .setAgentStatus(
        paneKey,
        { state: 'working', prompt: 'worker task', agentType: 'claude' },
        undefined,
        { updatedAt, turnStartedAt: now - 1000 },
        { tabId: TAB_ID, worktreeId: WORKTREE_ID },
        { providerSession: { key: 'session_id', id: '11111111-1111-4111-8111-111111111111' } }
      )
  const state = useAppStore.getState
  expect(state().tabsByWorktree[WORKTREE_ID]?.map((tab) => tab.id)).toEqual([TAB_ID])
  working(now - 100)
  const openPaneKey = `another-windows-tab:${LEAF_A}`
  state().setAgentStatus(
    openPaneKey,
    { state: 'done', prompt: 'open tab', agentType: 'claude' },
    undefined,
    undefined,
    { worktreeId: WORKTREE_ID }
  )
  useAppStore.setState({
    unreadAgentCompletionPanes: {
      [paneKey]: 'agent-completion',
      [openPaneKey]: 'agent-completion'
    }
  })
  const remove = (recordClose?: 'user') =>
    runtime.parts.layout.applyLayoutCommand({
      type: 'closeTabs',
      workspace: WORKTREE_ID,
      tabIds: [TAB_ID],
      recordClose
    })
  expect((await remove()).ok).toBe(true)
  await Promise.resolve()
  expect(state().tabsByWorktree[WORKTREE_ID]).toEqual([])
  expect(state().sleepingAgentSessionsByPaneKey[paneKey]?.state).toBe('working')
  expect(state().closedTerminalTabTombstonesByTabId[TAB_ID]).toBeUndefined()
  expect(state().agentStatusByPaneKey.has(paneKey)).toBe(true)
  expect((await remove('user')).ok).toBe(true)
  await Promise.resolve()
  expect(session().closedTerminalTabTombstonesByTabId?.[TAB_ID]?.reason).toBe('user')
  expect(positions).toEqual([sub.seq + 1, sub.seq + 2])
  expect(state().closedTerminalTabTombstonesByTabId[TAB_ID]?.reason).toBe('user')
  expect(state().sleepingAgentSessionsByPaneKey[paneKey]).toBeUndefined()
  expect([...state().agentStatusByPaneKey.keys()]).toEqual([openPaneKey])
  expect(Object.keys(state().unreadAgentCompletionPanes)).toEqual([openPaneKey])
  working(now)
  expect(state().sleepingAgentSessionsByPaneKey[paneKey]).toBeUndefined()
  resumeSleepingAgentSessionsForWorktree(WORKTREE_ID, { suppressNavigation: true })
  await layoutApplyTestTransport.settle()
  expect(layoutApplyTestTransport.sentOfType('createTerminalTab')).toEqual([])
  expect(state().sleepingAgentSessionsByPaneKey[paneKey]).toBeUndefined()
})

it("keeps a closed tab's agent row until its terminal exits, as a refused stop leaves it running", async () => {
  const exits: ((exit: { id: string; code: number }) => void)[] = []
  const unheard = () => () => {}
  vi.stubGlobal('window', {
    api: {
      pty: {
        onData: unheard,
        onReplay: unheard,
        onExit: (listener: (typeof exits)[number]) => {
          exits.push(listener)
          return () => {}
        }
      }
    }
  })
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
  const { runtime } = await setupMainOwnedWorkspace()
  useAppStore.setState({ repos: [REPO], groupsByWorktree: { [WORKTREE_ID]: [] } })
  const sync = openWorkspaceLayoutFrameSync(useAppStore)
  onTestFinished(() => sync.close())
  sync.start()
  const sub = runtime.parts.layout.subscribeWorkspaceLayoutsForWindow(MAIN_WINDOW_KEY, sync.receive)
  onTestFinished(sub.unsubscribe)
  sync.receive({ type: 'snapshot', workspaces: sub.snapshot, seq: sub.seq, epoch: sub.epoch })
  await Promise.resolve()
  const paneKey = `${TAB_ID}:${LEAF_A}`
  const state = useAppStore.getState
  state().setAgentStatus(paneKey, { state: 'waiting', prompt: 'worker task', agentType: 'claude' })
  useAppStore.setState({ unreadAgentCompletionPanes: { [paneKey]: 'agent-completion' } })

  await runtime.parts.layout.applyLayoutCommand({
    type: 'closeTabs',
    workspace: WORKTREE_ID,
    tabIds: [TAB_ID],
    recordClose: 'user'
  })
  await Promise.resolve()
  expect(state().tabsByWorktree[WORKTREE_ID]).toEqual([])
  expect(state().agentStatusByPaneKey.get(paneKey)?.state).toBe('waiting')
  expect(state().unreadAgentCompletionPanes[paneKey]).toBe('agent-completion')

  exits.forEach((exit) => exit({ id: PTY_A, code: 0 }))
  expect(state().agentStatusByPaneKey.has(paneKey)).toBe(false)
  expect(state().unreadAgentCompletionPanes).toEqual({})
})
