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
import { installSpawnDeferredSleep } from '@/components/terminal-pane/pty-connection/spawn/spawn-deferred-sleep'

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

async function openWorkspaceWith(records: SleepingAgentSessionRecord[]) {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  const main = await setupMainOwnedWorkspace()
  const saved = Object.fromEntries(records.map((record) => [record.paneKey, record]))
  main.setSession({ ...main.session(), sleepingAgentSessionsByPaneKey: saved })
  useAppStore.setState({
    repos: [REPO],
    groupsByWorktree: { [WORKTREE_ID]: [] },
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

afterEach(async () => {
  await layoutApplyTestTransport.settle()
  layoutApplyTestTransport.reset()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('drops the saved records of reopened agents from main in one edit', async () => {
  const main = await openWorkspaceWith([working(LIVE, 'live'), working(QUIT, 'quit')])

  expect(resumeSleepingAgentSessionsForWorktree(WORKTREE_ID, { suppressNavigation: true })).toBe(2)
  await layoutApplyTestTransport.settle()
  await Promise.all(main.edits)

  expect(main.savedKeys()).toEqual([])
  expect(main.edits).toHaveLength(1)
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
  let tabId = ''
  resumeSleepingAgentSessionsForWorktree(WORKTREE_ID, {
    suppressNavigation: true,
    onSessionLaunched: (launched) => (tabId = launched)
  })
  const { pendingStartupByTabId, terminalLayoutsByTabId } = useAppStore.getState()
  const paneKey = makePaneKey(tabId, terminalLayoutsByTabId[tabId]?.activeLeafId ?? '')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: keeping an unrun handle reads only these fields.
  const pane = {
    cacheKey: paneKey,
    paneStartup: pendingStartupByTabId[tabId],
    deps: { tabId, worktreeId: WORKTREE_ID }
  } as unknown as Parameters<typeof installSpawnDeferredSleep>[0]
  installSpawnDeferredSleep(pane)
  pane.keepUnrunResumeHandle(null)
  await layoutApplyTestTransport.settle()
  await Promise.all(main.edits)
  const inTab = { workspace: WORKTREE_ID, tabId }
  for (const { leafId } of layoutApplyTestTransport.sentOfType('createTerminalTab')) {
    await main.runtime.applyLayoutCommand({ type: 'createTerminalTab', ...inTab, leafId })
  }
  for (const { records, recordOnly } of layoutApplyTestTransport.sentOfType('sleep')) {
    await main.runtime.applyLayoutCommand({ type: 'sleep', ...inTab, records, recordOnly })
  }

  expect(main.savedKeys()).toEqual([paneKey])
  expect(main.session().sleepingAgentSessionsByPaneKey?.[paneKey]).toMatchObject({
    providerSession: { key: 'session_id', id: `conversation-${LIVE}` },
    state: 'working',
    origin: 'quit'
  })
})
