import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../src/shared/orca-profiles/constants'
import type { WorkspaceLayoutStreamEvent } from '../../../../src/shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { WorkspaceSessionState } from '../../../../src/shared/workspace-session/workspace-session-state-types'
import { runWithDraftWriteWindow } from '../../../../src/main/runtime/terminal/surface/window-layout-editor-drafts'
import { WorkspaceLayoutStream } from '../../../../src/main/runtime/terminal/surface/workspace-layout-stream'
import {
  dropEditsOnClose,
  keepDroppedEdits
} from '@/components/editor/save/flush/discard-editor-file-changes'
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

function sessionWith(drafts: Record<string, string | undefined>): WorkspaceSessionState {
  const paths = Object.keys(drafts)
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
        groupId: 'group-1',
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
      [WORKSPACE]: [
        {
          id: 'group-1',
          worktreeId: WORKSPACE,
          activeTabId: `tab-${OTHER}`,
          tabOrder: paths.map((filePath) => `tab-${filePath}`)
        }
      ]
    },
    tabGroupLayouts: { [WORKSPACE]: { type: 'leaf', groupId: 'group-1' } }
  }
}

/** One window drawing what main's real stream sends it. */
function openWindow(stored: WorkspaceSessionState) {
  let session = stored
  let written = (): void => {}
  const stream = new WorkspaceLayoutStream({
    store: () => ({
      getWorkspaceSession: () => session,
      getWorkspaceSessionHostIds: () => [LOCAL_EXECUTION_HOST_ID],
      onWorkspaceSessionWritten: (listener) => {
        written = () => listener(LOCAL_EXECUTION_HOST_ID, new Set([WORKSPACE]))
        return () => {}
      },
      onWorkspaceSessionOperationEnded: () => () => {}
    }),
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
    shareOf: () => ({ kind: 'all' }),
    onEvent: (event) => {
      events.push(event)
      cache.apply(event)
      draw(workspaceLayoutFrameBuildPatch)
    }
  })
  onTestFinished(sub.unsubscribe)
  cache.apply({ type: 'snapshot', epoch: sub.epoch, seq: sub.seq, workspaces: sub.snapshot })
  draw(fullLayoutFrameBuildPatch)
  return {
    events,
    write: async (writer: string | null, next: WorkspaceSessionState) => {
      session = next
      runWithDraftWriteWindow(writer, () => written())
      await stream.replyAfterCommit(async () => ({}))
    }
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

it("Don't Save on a closing window keeps the text until the close goes through", async () => {
  const window = openWindow(sessionWith({ [OTHER]: undefined, [NOTES]: 'unsaved' }))
  dropEditsOnClose(NOTES)
  await window.write(WINDOW, sessionWith({ [OTHER]: undefined, [NOTES]: undefined }))
  keepDroppedEdits()
  expect(notes()).toEqual({ draft: 'unsaved', isDirty: true })
})
