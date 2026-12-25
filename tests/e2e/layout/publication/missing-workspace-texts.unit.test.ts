import { toast } from 'sonner'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../src/shared/orca-profiles/constants'
import { windowViewRecordOf } from '../../../../src/shared/workspace-layout/persistence/window-view-record'
import type { WorkspaceSessionState } from '../../../../src/shared/workspace-session/workspace-session-state-types'
import { removeWorkspaceSessionOwners } from '../../../../src/main/persistence/restoring-sessions/session-owner-removal'
import { windowViewPatchForMain } from '../../../../src/main/persistence/window-save-view'
import { WorkspaceLayoutStream } from '../../../../src/main/runtime/terminal/surface/workspace-layout-stream'
import type { WorkspaceLayoutStreamDeps } from '../../../../src/main/runtime/terminal/surface/workspace-layout-stream-reconcile'
import { buildWorkspaceSessionPayload } from '@/lib/workspace/persistence/workspace-session'
import { openWorkspaceLayoutFrameSync } from '@/runtime/workspace-layout/frames/workspace-layout-frame-sync'
import { useAppStore } from '@/store/index'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'

vi.mock('@/store/index', async () => {
  const { createTestStore } = await import('@/store/testing/app-store-test-fixture')
  return { useAppStore: createTestStore() }
})
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', () => ({
  subscribeRuntimeLayout: () => ({ close() {} })
}))

const AWAY = `${TEST_REPO.id}::/away`
const FILE = '/away/a.txt'
const group = { id: 'group', worktreeId: AWAY, activeTabId: 'tab', tabOrder: ['tab'] }
const withOpenFile: WorkspaceSessionState = {
  ...getDefaultWorkspaceSession(),
  openFilesByWorktree: {
    [AWAY]: [
      {
        filePath: FILE,
        relativePath: 'a.txt',
        worktreeId: AWAY,
        language: 'plaintext',
        dirtyDraftContent: 'typed'
      }
    ]
  },
  unifiedTabs: {
    [AWAY]: [
      {
        id: 'tab',
        entityId: FILE,
        groupId: group.id,
        worktreeId: AWAY,
        contentType: 'editor',
        label: 'a.txt',
        customLabel: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      }
    ]
  },
  tabGroups: { [AWAY]: [group] },
  tabGroupLayouts: { [AWAY]: { type: 'leaf', groupId: group.id } }
}

afterEach(() => vi.restoreAllMocks())

it("keeps the window's latest text when main's frame drops the workspace before the window lists it", async () => {
  const notice = vi.spyOn(toast, 'warning').mockReturnValue('notice')
  let session = withOpenFile
  let written = (): void => {}
  const store: ReturnType<WorkspaceLayoutStreamDeps['store']> = {
    getWorkspaceSession: () => session,
    getWorkspaceSessionHostIds: () => [LOCAL_EXECUTION_HOST_ID],
    onWorkspaceSessionWritten: (listener) => {
      written = () => listener(LOCAL_EXECUTION_HOST_ID, new Set([AWAY]))
      return () => {}
    },
    onWorkspaceSessionOperationEnded: () => () => {}
  }
  const stream = new WorkspaceLayoutStream({
    store: () => store,
    homeHostId: () => LOCAL_EXECUTION_HOST_ID,
    liveTitle: () => null
  })
  useAppStore.setState({ repos: [TEST_REPO], groupsByWorktree: { [AWAY]: [] } })
  const frames = openWorkspaceLayoutFrameSync(useAppStore)
  onTestFinished(() => frames.close())
  frames.start()
  const sub = stream.subscribeForWindow({
    windowKey: 'main',
    shareOf: () => ({ kind: 'all' }),
    onEvent: (event) => frames.receive(event)
  })
  onTestFinished(sub.unsubscribe)
  frames.receive({ type: 'snapshot', epoch: sub.epoch, seq: sub.seq, workspaces: sub.snapshot })
  await Promise.resolve()
  const state = useAppStore.getState
  expect(state().editorDrafts[FILE]).toBe('typed')
  state().setEditorDraft(FILE, 'typed later')

  session = removeWorkspaceSessionOwners(session, new Set([AWAY]), {
    keepsUnsavedTexts: () => true
  })!
  written()
  await stream.replyAfterCommit(async () => ({}))
  await Promise.resolve()
  expect(state().openFiles).toEqual([])
  await vi.waitFor(() => expect(notice).toHaveBeenCalledOnce())

  const view = windowViewRecordOf(
    LOCAL_EXECUTION_HOST_ID,
    buildWorkspaceSessionPayload(state()),
    [AWAY],
    new Set(['openFilesByWorktree'])
  )
  const { patch } = windowViewPatchForMain(session, {}, LOCAL_EXECUTION_HOST_ID, view)
  expect({ ...session, ...patch }.openFilesByWorktree?.[AWAY]).toMatchObject([
    { filePath: FILE, dirtyDraftContent: 'typed later', workspaceMissing: true }
  ])
})
