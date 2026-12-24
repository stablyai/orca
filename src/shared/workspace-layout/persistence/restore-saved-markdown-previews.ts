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

/** The id the placement and the saved id agree on. Older builds saved a bare path, which takes the
 *  workspace it is placed in and its open source's host. */
function ownedPreviewId(tab: Tab, workspace: SavedWorkspace): string | null {
  const saved = parseMarkdownPreviewFileId(tab.entityId)
  // A renamed workspace moves the placement, not the id; only a folder shows another's file.
  if (
    saved &&
    (saved.worktreeId === workspace.worktreeId ||
      parseWorkspaceKey(workspace.worktreeId)?.type === 'folder')
  ) {
    return tab.entityId
  }
  const filePath = saved?.filePath ?? tab.entityId.slice(MARKDOWN_PREVIEW_ID_PREFIX.length)
  if (!isRuntimePathAbsolute(filePath)) {
    return null
  }
  const source = saved ? undefined : workspace.fileOf(filePath)
  // A server's file was never saved under a bare path, so one that matches is another document.
  const host = source?.runtimeEnvironmentId?.trim() ? undefined : source
  return markdownPreviewFileId({
    relativePath: filePath,
    ...host,
    ...saved?.host,
    filePath,
    worktreeId: workspace.worktreeId
  })
}

function relativePathOf(tab: Tab, filePath: string, worktreeId: string): string {
  const labelled = markdownPreviewLabelPath(tab.label ?? '')
  const comparable = (value: string): string => value.replaceAll('\\', '/')
  if (labelled && `/${comparable(filePath)}`.endsWith(`/${comparable(labelled)}`)) {
    return filePath.slice(-labelled.length)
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
  const { filePath, worktreeId } = saved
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

type RestoredWorkspace = {
  tabs: Tab[]
  views: Record<string, LayoutEditorView>
  activeFileId: string | null | undefined
}

function restoredWorkspace(
  session: WorkspaceSessionState,
  key: string,
  savedTabs: readonly Tab[],
  hostId: WorkspaceSessionPartitionId
): RestoredWorkspace {
  const workspace = savedWorkspace(
    normalizeWorkspaceSessionKeyToWorkspaceId(key),
    savedTabs,
    session.openFilesByWorktree?.[key]
  )
  let activeFileId = session.activeFileIdByWorktree?.[key]
  const views: [string, LayoutEditorView][] = []
  const tabs = savedTabs.map((savedTab) => {
    if (!isMarkdownPreviewTab(savedTab)) {
      return savedTab
    }
    const entityId = ownedPreviewId(savedTab, workspace) ?? savedTab.entityId
    const tab = entityId === savedTab.entityId ? savedTab : { ...savedTab, entityId }
    if (activeFileId === savedTab.entityId) {
      activeFileId = entityId
    }
    const view = restoredView(tab, workspace, hostId)
    if (view) {
      views.push([tab.id, view])
    }
    return tab
  })
  return { tabs, views: Object.fromEntries(views), activeFileId }
}

/** The views of a saved session's markdown previews, by workspace key and tab id. `session` is the
 *  same one unless an id had to be renamed to its workspace. */
export function restoreSavedMarkdownPreviews(
  session: WorkspaceSessionState,
  hostId: WorkspaceSessionPartitionId
): {
  session: WorkspaceSessionState
  views: Record<string, Record<string, LayoutEditorView>>
} {
  const views: Record<string, Record<string, LayoutEditorView>> = {}
  const unifiedTabs: NonNullable<WorkspaceSessionState['unifiedTabs']> = {}
  const activeFileIdByWorktree: Record<string, string> = {}
  for (const [key, savedTabs] of Object.entries(session.unifiedTabs ?? {})) {
    let restored: RestoredWorkspace
    try {
      if (!savedTabs.some(isMarkdownPreviewTab)) {
        continue
      }
      restored = restoredWorkspace(session, key, savedTabs, hostId)
    } catch (error) {
      // A malformed row must not cost the profile its load; this workspace stays as saved.
      console.warn('[workspace-session] Could not restore markdown previews:', key, error)
      continue
    }
    const { tabs, activeFileId } = restored
    if (Object.keys(restored.views).length > 0) {
      views[key] = restored.views
    }
    if (tabs.some((tab, index) => tab !== savedTabs[index])) {
      unifiedTabs[key] = tabs
    }
    if (activeFileId && activeFileId !== session.activeFileIdByWorktree?.[key]) {
      activeFileIdByWorktree[key] = activeFileId
    }
  }
  if (Object.keys(unifiedTabs).length === 0) {
    return { session, views }
  }
  return {
    session: {
      ...session,
      unifiedTabs: { ...session.unifiedTabs, ...unifiedTabs },
      activeFileIdByWorktree: { ...session.activeFileIdByWorktree, ...activeFileIdByWorktree }
    },
    views
  }
}
