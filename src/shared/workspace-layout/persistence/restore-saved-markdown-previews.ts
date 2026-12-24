// A markdown preview is saved as a tab alone: rebuild the views main held for them before it quit.

import { parseExecutionHostId } from '../../execution-host/execution-host'
import {
  isRuntimePathAbsolute,
  relativePathInsideRoot
} from '../../file-access/cross-platform-path'
import {
  normalizeWorkspaceSessionKeyToWorkspaceId,
  parseWorkspaceKey
} from '../../workspace/identity/workspace-scope'
import { ownedEditorFileId } from '../../workspace-session/workspace-session-pane-ownership'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../workspace-session/workspace-session-state-types'
import type { WorkspaceSessionPartitionId } from '../../workspace-session/teammate-homes-session-partition'
import { splitWorktreeIdForFilesystem } from '../../worktree/id'
import type { LayoutEditorView } from '../editor-tabs/layout-editor-view'
import {
  isMarkdownPreviewTab,
  MARKDOWN_PREVIEW_ID_PREFIX,
  markdownPreviewFileId,
  markdownPreviewLabelPath,
  parseMarkdownPreviewFileId
} from '../editor-tabs/markdown-preview-file-id'
import { createEditorTabFileResolver } from '../editor-tabs/workspace-layout-editor-tab-file'
import type { Tab } from '../tab-groups/tab-types'

type SavedWorkspace = {
  worktreeId: string
  fileOf: (entityId: string) => PersistedOpenFile | undefined
  /** Which open tab shows each file. */
  sourceIds: ReadonlyMap<PersistedOpenFile, string>
}

function savedWorkspace(
  worktreeId: string,
  tabs: readonly Tab[],
  editorFiles: readonly PersistedOpenFile[] | undefined
): SavedWorkspace {
  const fileOf = createEditorTabFileResolver({ worktreeId, tabs, editorFiles })
  const sourceIds = new Map<PersistedOpenFile, string>()
  for (const tab of tabs) {
    const file = tab.contentType === 'editor' ? fileOf(tab.entityId) : undefined
    if (file && !sourceIds.has(file)) {
      sourceIds.set(file, tab.entityId)
    }
  }
  return { worktreeId, fileOf, sourceIds }
}

/** Older builds saved a bare path; the workspace it is placed in and its open source name the rest. */
function ownedPreviewId(tab: Tab, workspace: SavedWorkspace): string | null {
  if (parseMarkdownPreviewFileId(tab.entityId)) {
    return tab.entityId
  }
  const filePath = tab.entityId.slice(MARKDOWN_PREVIEW_ID_PREFIX.length)
  if (!isRuntimePathAbsolute(filePath)) {
    return null
  }
  const source = workspace.fileOf(filePath)
  // A server's file was never saved under a bare path, so one that matches is another document.
  const host = source?.runtimeEnvironmentId?.trim() ? undefined : source
  return markdownPreviewFileId({
    relativePath: filePath,
    ...host,
    filePath,
    worktreeId: workspace.worktreeId
  })
}

function relativePathOf(tab: Tab, filePath: string, worktreeId: string): string {
  const labelled = markdownPreviewLabelPath(tab.label ?? '')
  const comparable = (value: string): string => value.replaceAll('\\', '/')
  if (labelled && `/${comparable(filePath)}`.endsWith(`/${comparable(labelled)}`)) {
    return labelled
  }
  const root = splitWorktreeIdForFilesystem(worktreeId)?.worktreePath
  return (root && relativePathInsideRoot(root, filePath)) || filePath
}

function restoredView(
  tab: Tab,
  workspace: SavedWorkspace,
  hostId: WorkspaceSessionPartitionId
): LayoutEditorView | null {
  const saved = parseMarkdownPreviewFileId(tab.entityId)
  if (!saved || !isRuntimePathAbsolute(saved.filePath)) {
    return null
  }
  const { filePath } = saved
  // A placement follows a renamed workspace and the id does not; only a folder shows another's file.
  const worktreeId =
    parseWorkspaceKey(workspace.worktreeId)?.type === 'folder'
      ? saved.worktreeId
      : workspace.worktreeId
  const { outsideWorkspace, ...savedHost } = saved.host
  // A paired desktop's id names this server by that desktop's own id for it, which means nothing here.
  const host =
    savedHost.runtimeEnvironmentId && parseExecutionHostId(hostId)?.kind !== 'runtime'
      ? {}
      : savedHost
  const ownedSourceId = ownedEditorFileId(filePath, worktreeId, host.runtimeEnvironmentId)
  const source = workspace.fileOf(ownedSourceId)
  return {
    view: {
      mode: 'markdown-preview',
      markdownPreviewSourceFileId: (source && workspace.sourceIds.get(source)) ?? ownedSourceId
    },
    file: {
      ...(worktreeId !== workspace.worktreeId ? { worktreeId } : {}),
      filePath,
      relativePath: outsideWorkspace ? filePath : relativePathOf(tab, filePath, worktreeId),
      language: 'markdown',
      ...host
    }
  }
}

/** The views of a saved session's markdown previews, by workspace key and tab id. `session` is the
 *  same one unless an older build's bare ids had to be named by their owner. */
export function restoreSavedMarkdownPreviews(
  session: WorkspaceSessionState,
  hostId: WorkspaceSessionPartitionId
): {
  session: WorkspaceSessionState
  views: Record<string, Record<string, LayoutEditorView>>
} {
  const views: Record<string, Record<string, LayoutEditorView>> = {}
  let unifiedTabs = session.unifiedTabs
  for (const [key, savedTabs] of Object.entries(session.unifiedTabs ?? {})) {
    if (!savedTabs.some(isMarkdownPreviewTab)) {
      continue
    }
    const workspace = savedWorkspace(
      normalizeWorkspaceSessionKeyToWorkspaceId(key),
      savedTabs,
      session.openFilesByWorktree?.[key]
    )
    const tabs = savedTabs.map((tab) => {
      const entityId = isMarkdownPreviewTab(tab) ? ownedPreviewId(tab, workspace) : null
      return entityId && entityId !== tab.entityId ? { ...tab, entityId } : tab
    })
    if (tabs.some((tab, index) => tab !== savedTabs[index])) {
      unifiedTabs = { ...unifiedTabs, [key]: tabs }
    }
    for (const tab of tabs) {
      const view = isMarkdownPreviewTab(tab) ? restoredView(tab, workspace, hostId) : null
      if (view) {
        views[key] = { ...views[key], [tab.id]: view }
      }
    }
  }
  return {
    session: unifiedTabs === session.unifiedTabs ? session : { ...session, unifiedTabs },
    views
  }
}
