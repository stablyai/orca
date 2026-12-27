// A markdown preview is saved as a tab alone: rebuild the views main held for them before it quit.

import { parseExecutionHostId } from '../../execution-host/execution-host'
import {
  isRuntimePathAbsolute,
  relativePathInsideRoot
} from '../../file-access/cross-platform-path'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../workspace/identity/workspace-scope'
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
  markdownPreviewLabel,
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

export type SavedWorktrees = {
  /** A workspace's folder. */
  rootOf: (workspaceId: string) => string | undefined
  /** The one saved worktree at `root`; undefined for none, or for several. */
  idAt: (root: string) => string | undefined
}

/** Older builds saved a bare path: name its owner. It takes its open source's host. */
function withOwnedPreviewId(tab: Tab, workspace: SavedWorkspace, worktrees: SavedWorktrees): Tab {
  const filePath = tab.entityId.slice(MARKDOWN_PREVIEW_ID_PREFIX.length)
  if (parseMarkdownPreviewFileId(tab.entityId) || !isRuntimePathAbsolute(filePath)) {
    return tab
  }
  const source = workspace.fileOf(filePath)
  // A server's file was never saved under a bare path, so one that matches is another document.
  const host = source?.runtimeEnvironmentId?.trim() ? undefined : source
  const labelled = labelledPath(tab, filePath)
  // The label is the path inside its owner, so what precedes it is the owner's folder.
  const labelRoot = labelled && filePath.slice(0, -labelled.length)
  const root = worktrees.rootOf(workspace.worktreeId)
  const elsewhere =
    !!labelRoot && !(root && relativePathInsideRoot(root, labelRoot) === '') ? labelRoot : null
  const owner = elsewhere && !source ? worktrees.idAt(elsewhere) : undefined
  return {
    ...tab,
    entityId: markdownPreviewFileId({
      relativePath: filePath,
      ...host,
      filePath,
      worktreeId: owner ?? workspace.worktreeId
    }),
    // Read inside this workspace, another folder's relative path would name a different document.
    ...(elsewhere && !owner
      ? {
          label: markdownPreviewLabel((root && relativePathInsideRoot(root, filePath)) || filePath)
        }
      : {})
  }
}

/** The tab's label when it ends the path, spelled as the path is. */
function labelledPath(tab: Tab, filePath: string): string | null {
  const labelled = markdownPreviewLabelPath(tab.label ?? '')
  const comparable = (value: string): string => value.replaceAll('\\', '/')
  return labelled && `/${comparable(filePath)}`.endsWith(`/${comparable(labelled)}`)
    ? filePath.slice(-labelled.length)
    : null
}

function relativePathOf(tab: Tab, filePath: string, worktreeId: string): string {
  const labelled = labelledPath(tab, filePath)
  if (labelled) {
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
  const { filePath, worktreeId } = saved
  const { outsideWorkspace, ...savedHost } = saved.host
  // A paired desktop's id names this server by that desktop's own id for it, which means nothing here.
  const host =
    savedHost.runtimeEnvironmentId && parseExecutionHostId(hostId)?.kind !== 'runtime'
      ? { hostAuthorizedPath: savedHost.hostAuthorizedPath }
      : savedHost
  const ownedSourceId = ownedEditorFileId(filePath, worktreeId, host.runtimeEnvironmentId)
  const source = workspace.fileOf(ownedSourceId)
  const hostAuthorizedPath = savedHost.hostAuthorizedPath ?? source?.hostAuthorizedPath
  return {
    view: {
      mode: 'markdown-preview',
      markdownPreviewSourceFileId: (source && workspace.sourceIds.get(source)) ?? ownedSourceId
    },
    file: {
      ...(worktreeId !== workspace.worktreeId ? { worktreeId } : {}),
      filePath,
      relativePath:
        outsideWorkspace || hostAuthorizedPath
          ? filePath
          : relativePathOf(tab, filePath, worktreeId),
      language: 'markdown',
      ...host,
      ...(hostAuthorizedPath ? { hostAuthorizedPath } : {})
    }
  }
}

type RestoredWorkspace = {
  tabs: Tab[]
  views: Record<string, LayoutEditorView>
}

function restoredWorkspace(
  session: WorkspaceSessionState,
  key: string,
  savedTabs: readonly Tab[],
  hostId: WorkspaceSessionPartitionId,
  worktrees: SavedWorktrees
): RestoredWorkspace {
  const workspace = savedWorkspace(
    normalizeWorkspaceSessionKeyToWorkspaceId(key),
    savedTabs,
    session.openFilesByWorktree?.[key]
  )
  const views: [string, LayoutEditorView][] = []
  const tabs = savedTabs.map((savedTab) => {
    if (!isMarkdownPreviewTab(savedTab)) {
      return savedTab
    }
    const tab = withOwnedPreviewId(savedTab, workspace, worktrees)
    const view = restoredView(tab, workspace, hostId)
    if (view) {
      views.push([tab.id, view])
    }
    return tab
  })
  return { tabs, views: Object.fromEntries(views) }
}

/** The views of a saved session's markdown previews, by workspace key and tab id. `session` is the
 *  same one unless an older build's bare id had to be named by its owner. */
export function restoreSavedMarkdownPreviews(
  session: WorkspaceSessionState,
  hostId: WorkspaceSessionPartitionId,
  worktrees: SavedWorktrees
): {
  session: WorkspaceSessionState
  views: Record<string, Record<string, LayoutEditorView>>
} {
  const views: Record<string, Record<string, LayoutEditorView>> = {}
  const unifiedTabs: NonNullable<WorkspaceSessionState['unifiedTabs']> = {}
  for (const [key, savedTabs] of Object.entries(session.unifiedTabs ?? {})) {
    let restored: RestoredWorkspace
    try {
      if (!savedTabs.some(isMarkdownPreviewTab)) {
        continue
      }
      restored = restoredWorkspace(session, key, savedTabs, hostId, worktrees)
    } catch (error) {
      // A malformed row must not cost the profile its load; this workspace stays as saved.
      console.warn('[workspace-session] Could not restore markdown previews:', key, error)
      continue
    }
    const { tabs } = restored
    if (Object.keys(restored.views).length > 0) {
      views[key] = restored.views
    }
    if (tabs.some((tab, index) => tab !== savedTabs[index])) {
      unifiedTabs[key] = tabs
    }
  }
  if (Object.keys(unifiedTabs).length === 0) {
    return { session, views }
  }
  return {
    session: { ...session, unifiedTabs: { ...session.unifiedTabs, ...unifiedTabs } },
    views
  }
}
