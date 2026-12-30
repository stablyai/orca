import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../src/shared/orca-profiles/constants'
import { workspaceIdentityOf } from '../../../../src/shared/window-ownership/window-claims'
import type { WorkspaceShare } from '../../../../src/shared/window-ownership/window-group-claims'
import { windowViewRecordOf } from '../../../../src/shared/workspace-layout/persistence/window-view-record'
import type { WorkspaceLayoutStreamEvent } from '../../../../src/shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { WorkspaceSessionState } from '../../../../src/shared/workspace-session/workspace-session-state-types'
import { windowViewPatchForMain } from '../../../../src/main/persistence/window-save-view'
import { runWithDraftWriteWindow } from '../../../../src/main/runtime/terminal/surface/window-layout-editor-drafts'
import { WorkspaceLayoutStream } from '../../../../src/main/runtime/terminal/surface/workspace-layout-stream'
import type { WorkspaceLayoutStreamDeps } from '../../../../src/main/runtime/terminal/surface/workspace-layout-stream-reconcile'
import { createWindowSessionFencer } from '../../../../src/main/runtime/window-ownership/window-view/window-view-session-fencer'
import { buildWorkspaceSessionPayload } from '@/lib/workspace/persistence/workspace-session'
import {
  fullLayoutFrameBuildPatch,
  workspaceLayoutFrameBuildPatch
} from '@/runtime/workspace-layout/frames/workspace-layout-frame-builds'
import { useAppStore } from '@/store/index'
import { applyOpenFileToState } from '@/store/slices/editor/opening/open-file-apply'
import { NO_HELD_TABS } from '@/store/workspace-layout/frames/workspace-layout-frame-held-tabs'
import { MutableWorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'

vi.mock('@/store/index', async () => {
  const { createTestStore } = await import('@/store/testing/app-store-test-fixture')
  return { useAppStore: createTestStore() }
})

afterEach(() => useAppStore.setState(useAppStore.getInitialState(), true))

const WORKSPACE = 'repo-1::/workspace'
const NOTES = '/workspace/notes.txt'
const OTHER = '/workspace/other.txt'
const WINDOW = 'main'
const GROUP = 'group-1'
const TAB_WINDOW_GROUP = 'group-2'

function sessionWith(
  drafts: Record<string, string | undefined>,
  notesGroup = GROUP
): WorkspaceSessionState {
  const paths = Object.keys(drafts)
  const groupOf = (filePath: string): string => (filePath === NOTES ? notesGroup : GROUP)
  const groupIds = [...new Set(paths.map(groupOf))]
  return {
    ...getDefaultWorkspaceSession(),
    openFilesByWorktree: {
      [WORKSPACE]: paths.map((filePath) => ({
        filePath,
        relativePath: filePath.slice('/workspace/'.length),
        worktreeId: WORKSPACE,
        language: 'plaintext',
        dirtyDraftContent: drafts[filePath]
      }))
    },
    unifiedTabs: {
      [WORKSPACE]: paths.map((filePath, sortOrder) => ({
        id: `tab-${filePath}`,
        entityId: filePath,
        groupId: groupOf(filePath),
        worktreeId: WORKSPACE,
        contentType: 'editor',
        label: filePath,
        customLabel: null,
        color: null,
        sortOrder,
        createdAt: 1
      }))
    },
    tabGroups: {
      [WORKSPACE]: groupIds.map((id) => {
        const tabOrder = paths.filter((path) => groupOf(path) === id).map((path) => `tab-${path}`)
        return { id, worktreeId: WORKSPACE, activeTabId: tabOrder[0] ?? null, tabOrder }
      })
    },
    tabGroupLayouts: {
      [WORKSPACE]:
        groupIds.length === 1
          ? { type: 'leaf', groupId: GROUP }
          : {
              type: 'split',
              direction: 'horizontal',
              ratio: 0.5,
              first: { type: 'leaf', groupId: GROUP },
              second: { type: 'leaf', groupId: TAB_WINDOW_GROUP }
            }
    }
  }
}

/** One window drawing what main's real stream sends it. */
function openWindow(stored: WorkspaceSessionState, firstShare: WorkspaceShare = { kind: 'all' }) {
  let session = stored
  let share = firstShare
  let written = (): void => {}
  const store: ReturnType<WorkspaceLayoutStreamDeps['store']> = {
    getWorkspaceSession: () => session,
    getWorkspaceSessionHostIds: () => [LOCAL_EXECUTION_HOST_ID],
    getAllWorkspaceSessionPartitionIds: () => [LOCAL_EXECUTION_HOST_ID],
    onWorkspaceSessionWritten: (listener) => {
      written = () => listener(LOCAL_EXECUTION_HOST_ID, new Set([WORKSPACE]))
      return () => {}
    },
    onWorkspaceSessionOperationEnded: () => () => {}
  }
  const stream = new WorkspaceLayoutStream({
    store: () => store,
    homeHostId: () => LOCAL_EXECUTION_HOST_ID,
    liveTitle: () => null
  })
  const cache = new MutableWorkspaceLayoutCache()
  const draw = (build: typeof workspaceLayoutFrameBuildPatch): void =>
    useAppStore.setState((state) =>
      build(state, cache.current, [WORKSPACE], {
        keepsTerminalLayout: () => false,
        newRowFields: () => null,
        held: NO_HELD_TABS,
        hidesHosted: 'desktopOnly'
      })
    )
  const events: WorkspaceLayoutStreamEvent[] = []
  const sub = stream.subscribeForWindow({
    windowKey: WINDOW,
    shareOf: () => share,
    onEvent: (event) => {
      events.push(event)
      cache.apply(event)
      draw(workspaceLayoutFrameBuildPatch)
    }
  })
  onTestFinished(sub.unsubscribe)
  cache.apply({ type: 'snapshot', epoch: sub.epoch, seq: sub.seq, workspaces: sub.snapshot })
  draw(fullLayoutFrameBuildPatch)
  const fencer = createWindowSessionFencer({
    ownerOf: () => WINDOW,
    shareOf: () => share,
    hasSecondaryClaims: () => share.kind === 'groups',
    updateWindowView: () => {}
  })
  const write = async (writer: string | null, next: WorkspaceSessionState): Promise<void> => {
    session = next
    runWithDraftWriteWindow(writer, () => written())
    await stream.replyAfterCommit(async () => ({}))
  }
  const buildSave = () =>
    windowViewRecordOf(
      LOCAL_EXECUTION_HOST_ID,
      buildWorkspaceSessionPayload(useAppStore.getState()),
      [WORKSPACE],
      new Set(['openFilesByWorktree'])
    )
  return {
    events,
    write,
    buildSave,
    takeSave: async (save: ReturnType<typeof buildSave>): Promise<void> => {
      const view = fencer.fenceView(session, save, LOCAL_EXECUTION_HOST_ID, WINDOW)
      const { patch } = windowViewPatchForMain(session, {}, LOCAL_EXECUTION_HOST_ID, view)
      await write(WINDOW, { ...session, ...patch })
    },
    takeAllGroups: (): void => {
      share = { kind: 'all' }
      stream.publishOwnerChange([workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WORKSPACE)])
    },
    storedNotesDraft: () =>
      session.openFilesByWorktree?.[WORKSPACE]?.find((file) => file.filePath === NOTES)
        ?.dirtyDraftContent
  }
}

const notes = () => {
  const { editorDrafts, openFiles } = useAppStore.getState()
  return {
    draft: editorDrafts[NOTES],
    isDirty: openFiles.find((file) => file.id === NOTES)?.isDirty
  }
}

it('a draft this window saved does not come back when the file is closed and opened again', async () => {
  const window = openWindow(sessionWith({ [OTHER]: undefined, [NOTES]: 'unsaved' }))
  expect(notes()).toEqual({ draft: 'unsaved', isDirty: true })

  useAppStore.getState().setEditorDraft(NOTES, 'unsaved, then more')
  await window.write(WINDOW, sessionWith({ [OTHER]: undefined, [NOTES]: 'unsaved, then more' }))
  expect(window.events).toEqual([])

  useAppStore.getState().clearEditorDraft(NOTES)
  useAppStore.getState().markFileDirty(NOTES, false)
  await window.write(WINDOW, sessionWith({ [OTHER]: undefined, [NOTES]: undefined }))
  await window.write(null, sessionWith({ [OTHER]: undefined }))
  expect(notes()).toEqual({ draft: undefined, isDirty: undefined })

  useAppStore.setState((state) =>
    applyOpenFileToState(
      state,
      {
        filePath: NOTES,
        relativePath: 'notes.txt',
        worktreeId: WORKSPACE,
        language: 'plaintext',
        mode: 'edit'
      },
      undefined,
      {
        editorItemFileId: NOTES,
        editorItemTargetGroupId: undefined,
        editorItemIsPreview: false,
        refused: false
      }
    )
  )
  await window.write(null, sessionWith({ [OTHER]: undefined, [NOTES]: undefined }))
  expect(notes()).toEqual({ draft: undefined, isDirty: false })
})

it('a returning tab keeps its text when main then takes a save built before it came back', async () => {
  const typed = { draft: 'typed in the tab window', isDirty: true }
  const window = openWindow(
    sessionWith({ [OTHER]: undefined, [NOTES]: typed.draft }, TAB_WINDOW_GROUP),
    { kind: 'groups', groupIds: new Set([GROUP]) }
  )
  expect(notes()).toEqual({ draft: undefined, isDirty: undefined })
  const olderSave = window.buildSave()

  window.takeAllGroups()
  expect(notes()).toEqual(typed)
  await window.takeSave(olderSave)
  expect(window.storedNotesDraft()).toBeUndefined()
  expect(notes()).toEqual(typed)

  await window.takeSave(window.buildSave())
  expect(window.storedNotesDraft()).toBe(typed.draft)
  expect(notes()).toEqual(typed)
})
