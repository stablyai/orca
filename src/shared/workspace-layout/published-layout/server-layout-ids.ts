// Shared server <-> desktop layout ID translation used by both desktop main (ownership reads) and renderer frames.

import type { LayoutEditorView } from '../editor-tabs/layout-editor-view'
import { toRuntimeExecutionHostId, type ExecutionHostId } from '../../execution-host/execution-host'
import { toRemoteRuntimePtyId } from '../../remote-runtime/remote-runtime-pty-id'
import type { TabContentType } from '../tab-groups/tab-types'
import { withShownTabIds } from '../tab-groups/tab-folders'
import {
  isWebTerminalSurfaceTabId,
  toHostSessionTabId,
  toWebTerminalSurfaceTabId
} from '../terminal-surface-id'
import {
  ownedEditorFileId,
  reownedDiffEditorFileId
} from '../../workspace-session/workspace-session-pane-ownership'
import { pruneGroupLayout } from '../../workspace-session/workspace-session-terminal-tab-close'
import type {
  PublishedEditorFile,
  PublishedPane,
  PublishedTab,
  PublishedWorkspaceLayout
} from './workspace-layout-published'

/** Which tab ids a kind changes: a terminal's take the mirror's surface prefix, others keep theirs. */
const TAB_ID_RULES: Record<TabContentType, 'terminal' | 'kept'> = {
  terminal: 'terminal',
  editor: 'kept',
  diff: 'kept',
  'conflict-review': 'kept',
  'check-details': 'kept',
  'git-graph': 'kept',
  'pull-request': 'kept',
  'agent-session': 'kept',
  browser: 'kept',
  simulator: 'kept',
  room: 'kept'
}

function isKnownServerTabKind(kind: string): kind is TabContentType {
  return typeof kind === 'string' && Object.hasOwn(TAB_ID_RULES, kind)
}

function tabIdRule(kind: string): 'terminal' | 'kept' {
  const rule = isKnownServerTabKind(kind) ? TAB_ID_RULES[kind] : undefined
  if (!rule) {
    // A newer server's tab kind: drawing it under raw ids would mix two id spaces.
    throw new Error(`server layout: unknown tab kind ${kind}`)
  }
  return rule
}

type FilteredServerLayout = {
  readonly layout: PublishedWorkspaceLayout
  readonly droppedKinds: readonly string[]
}

/** Drop tabs whose kind this build does not understand, along with their group refs and now-empty groups. */
export function filterUnknownServerTabKinds(
  layout: PublishedWorkspaceLayout
): FilteredServerLayout {
  if (layout.tabs.every((tab) => isKnownServerTabKind(tab.kind))) {
    return { layout, droppedKinds: [] }
  }
  const droppedKinds: string[] = []
  const droppedTabIds = new Set<string>()
  const keptTabIds = new Set<string>()
  const tabs: PublishedTab[] = []
  for (const tab of layout.tabs) {
    if (isKnownServerTabKind(tab.kind)) {
      keptTabIds.add(tab.id)
      tabs.push(tab)
    } else {
      const kind = typeof tab.kind === 'string' ? tab.kind : String(tab.kind)
      if (!droppedKinds.includes(kind)) {
        droppedKinds.push(kind)
      }
      droppedTabIds.add(tab.id)
    }
  }
  // A group unknown-kind tabs alone filled goes too, or this desktop draws an empty pane for it.
  const groups = layout.groups.flatMap((group) => {
    const kept = group.tabIds.filter((id) => !droppedTabIds.has(id) || keptTabIds.has(id))
    return kept.length === 0 && group.tabIds.length > 0 ? [] : [withShownTabIds(group, kept)]
  })
  const { groupLayout, ...rest } = layout
  const tree =
    groups.length < layout.groups.length
      ? pruneGroupLayout(groupLayout, new Set(groups.map((group) => group.id)))
      : groupLayout
  return {
    layout: {
      ...rest,
      ...(tree ? { groupLayout: tree } : {}),
      groups,
      tabs
    },
    droppedKinds
  }
}

/** Whether a bound pane without a handle still waits for one; false once that wait ran out. */
export type AwaitsServerPaneHandle = (hostTabId: string, leafId: string) => boolean

/** A server editor tab names its file by path or by owned id; the desktop always uses the owned id. */
export function desktopEditorEntityId(
  entityId: string,
  layout: PublishedWorkspaceLayout,
  environmentId: string
): string {
  const filePath =
    (entityId.startsWith('editor:')
      ? layout.editorFiles.find(
          (candidate) =>
            ownedEditorFileId(
              candidate.filePath,
              layout.worktreeId,
              candidate.runtimeEnvironmentId
            ) === entityId
        )?.filePath
      : undefined) ??
    // Why only the path: every desktop record of a server file is owned by that server, whichever server record a bare path names.
    (layout.editorFiles.some((candidate) => candidate.filePath === entityId) ? entityId : null)
  return filePath === null
    ? entityId
    : ownedEditorFileId(filePath, layout.worktreeId, environmentId)
}

/** Pre-index a server layout's editor files once so translating all tabs stays O(tabs + files). */
export function createDesktopEditorEntityIdResolver(
  layout: PublishedWorkspaceLayout,
  environmentId: string
): (entityId: string) => string {
  const barePaths = new Set(layout.editorFiles.map((candidate) => candidate.filePath))
  let byOwnedId: Map<string, string> | null = null
  return (entityId: string): string => {
    let filePath: string | null = null
    if (entityId.startsWith('editor:')) {
      if (!byOwnedId) {
        byOwnedId = new Map()
        for (const candidate of layout.editorFiles) {
          const owned = ownedEditorFileId(
            candidate.filePath,
            layout.worktreeId,
            candidate.runtimeEnvironmentId
          )
          if (!byOwnedId.has(owned)) {
            byOwnedId.set(owned, candidate.filePath)
          }
        }
      }
      filePath = byOwnedId.get(entityId) ?? null
    }
    filePath ??= barePaths.has(entityId) ? entityId : null
    return filePath === null
      ? entityId
      : ownedEditorFileId(filePath, layout.worktreeId, environmentId)
  }
}

/** A desktop editor view's file as its server knows it: owned by no environment. */
export function serverEditorViewFile(file: LayoutEditorView['file']): LayoutEditorView['file'] {
  const { runtimeEnvironmentId: _desktopOwner, ...serverFile } = file
  return serverFile
}

export function desktopEditorFile(
  file: PublishedEditorFile,
  environmentId: string
): PublishedEditorFile {
  // The server's SSH target names a host of the server's, never one of this desktop's.
  const { externalSshTargetId: _serverTarget, ...rest } = file
  return { ...rest, runtimeEnvironmentId: environmentId }
}

export function desktopEditorViewFile(
  file: LayoutEditorView['file'],
  environmentId: string
): LayoutEditorView['file'] {
  const { externalSshTargetId: _serverTarget, ...rest } = file
  return { ...rest, runtimeEnvironmentId: environmentId }
}

/** A desktop editor file id as the server knows it: its own file, owned by no environment; unchanged
 *  when no record names it (`desktopEditorEntityId` then hands it back unchanged too). */
export function serverEditorFileId(
  fileId: string,
  worktreeId: string,
  files: readonly Pick<PublishedEditorFile, 'filePath' | 'runtimeEnvironmentId'>[]
): string {
  if (!fileId.startsWith('editor:')) {
    return fileId
  }
  const file = files.find(
    (candidate) =>
      ownedEditorFileId(candidate.filePath, worktreeId, candidate.runtimeEnvironmentId) === fileId
  )
  return file ? ownedEditorFileId(file.filePath, worktreeId, undefined) : fileId
}

export function serverEditorEntityId(entityId: string, layout: PublishedWorkspaceLayout): string {
  return serverEditorFileId(entityId, layout.worktreeId, layout.editorFiles)
}

function desktopPane(
  pane: PublishedPane,
  hostTabId: string,
  environmentId: string,
  awaitsHandle: AwaitsServerPaneHandle
): PublishedPane {
  const { ptyId, ptyGeneration, terminalHandle, ...rest } = pane
  if (terminalHandle) {
    return {
      ...rest,
      ptyId: toRemoteRuntimePtyId(terminalHandle, environmentId),
      ...(ptyGeneration !== undefined ? { ptyGeneration } : {})
    }
  }
  if (!ptyId) {
    return rest
  }
  // Bounded wait when a live/bind-first PTY has ptyId without a handle yet; expires after SERVER_HANDLE_WAIT_MS
  // so dead persisted PTYs after reboot still become startable without spawning duplicates on live PTYs.
  if (rest.status !== undefined) {
    return rest
  }
  return awaitsHandle(hostTabId, pane.leafId) ? { status: 'starting', ...rest } : rest
}

function desktopTab(
  tab: PublishedTab,
  layout: PublishedWorkspaceLayout,
  host: ExecutionHostId,
  environmentId: string,
  awaitsHandle: AwaitsServerPaneHandle,
  resolveEditorEntityId: (entityId: string) => string
): PublishedTab {
  const terminal = tabIdRule(tab.kind) === 'terminal'
  return {
    ...tab,
    // The mirror names a terminal tab by its terminal's id alone, tab-bar entry included.
    id: terminal ? toWebTerminalSurfaceTabId(tab.entityId) : tab.id,
    entityId: terminal
      ? toWebTerminalSurfaceTabId(tab.entityId)
      : tab.kind === 'editor'
        ? resolveEditorEntityId(tab.entityId)
        : tab.kind === 'diff'
          ? reownedDiffEditorFileId(tab.entityId, layout.worktreeId, environmentId)
          : tab.entityId,
    executionHostId: host,
    ...(tab.editorView
      ? {
          editorView: {
            ...tab.editorView,
            file: desktopEditorViewFile(tab.editorView.file, environmentId)
          }
        }
      : {}),
    ...(tab.terminal
      ? {
          terminal: {
            ...tab.terminal,
            panes: tab.terminal.panes.map((pane) =>
              desktopPane(pane, tab.entityId, environmentId, awaitsHandle)
            )
          }
        }
      : {})
  }
}

/** One workspace of a server's frames under this desktop's ids. */
export function serverLayoutForDesktop(
  layout: PublishedWorkspaceLayout,
  environmentId: string,
  awaitsHandle: AwaitsServerPaneHandle = () => true
): PublishedWorkspaceLayout {
  const { layout: known } = filterUnknownServerTabKinds(layout)
  const host = toRuntimeExecutionHostId(environmentId)
  const terminalEntityByTabId = new Map(
    known.tabs
      .filter((tab) => tabIdRule(tab.kind) === 'terminal')
      .map((tab) => [tab.id, tab.entityId])
  )
  const tabId = (id: string) => {
    const entityId = terminalEntityByTabId.get(id)
    return entityId === undefined ? id : toWebTerminalSurfaceTabId(entityId)
  }
  const resolveEditorEntityId = createDesktopEditorEntityIdResolver(known, environmentId)
  return {
    ...known,
    groups: known.groups.map((group) => ({
      ...group,
      tabIds: group.tabIds.map(tabId),
      ...(group.folders
        ? {
            folders: group.folders.map((folder) => ({
              ...folder,
              tabIds: folder.tabIds.map(tabId)
            }))
          }
        : {})
    })),
    tabs: known.tabs.map((tab) =>
      desktopTab(tab, known, host, environmentId, awaitsHandle, resolveEditorEntityId)
    ),
    editorFiles: known.editorFiles.map((file) => desktopEditorFile(file, environmentId)),
    browserTabs: known.browserTabs
  }
}

/** A desktop tab id as the server knows it. */
export function serverTabIdOf(desktopTabId: string): string {
  return isWebTerminalSurfaceTabId(desktopTabId) ? toHostSessionTabId(desktopTabId) : desktopTabId
}
