// Shared server <-> desktop layout ID translation used by both desktop main (ownership reads) and renderer frames.

import type { LayoutEditorView } from '../editor-tabs/layout-editor-view'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../layout-owner-switch'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import { toRemoteRuntimePtyId } from '../../remote-runtime/remote-runtime-pty-id'
import type { TabContentType } from '../tab-groups/tab-types'
import {
  isWebTerminalSurfaceTabId,
  toHostSessionTabId,
  toWebTerminalSurfaceTabId
} from '../terminal-surface-id'
import {
  ownedEditorFileId,
  reownedDiffEditorFileId
} from '../../workspace-session/workspace-session-pane-ownership'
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
  'agent-session': 'kept',
  browser: 'kept',
  simulator: 'kept',
  room: 'kept'
}

function isKnownTabKind(kind: string): kind is TabContentType {
  return Object.hasOwn(TAB_ID_RULES, kind)
}

function tabIdRule(kind: string): 'terminal' | 'kept' {
  const rule = isKnownTabKind(kind) ? TAB_ID_RULES[kind] : undefined
  if (!rule) {
    // A newer server's tab kind: drawing it under raw ids would mix two id spaces.
    throw new Error(`server layout: unknown tab kind ${kind}`)
  }
  return rule
}

/** The handle session.tabs gives a server terminal tab's pane; null while it has none. */
export type ServerTerminalHandleOf = (hostTabId: string, leafId: string) => string | null

/** Whether a bound pane without a handle still waits for one; false once that wait ran out. */
export type AwaitsServerPaneHandle = (hostTabId: string, leafId: string) => boolean

/** A server editor tab names its file by path or by owned id; the desktop always uses the owned id. */
export function desktopEditorEntityId(
  entityId: string,
  layout: PublishedWorkspaceLayout,
  environmentId: string
): string {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return entityId
  }
  const filePath =
    layout.editorFiles.find(
      (candidate) =>
        ownedEditorFileId(candidate.filePath, layout.worktreeId, candidate.runtimeEnvironmentId) ===
        entityId
    )?.filePath ??
    // Why only the path: every desktop record of a server file is owned by that server, whichever server record a bare path names.
    (layout.editorFiles.some((candidate) => candidate.filePath === entityId) ? entityId : null)
  return filePath === null
    ? entityId
    : ownedEditorFileId(filePath, layout.worktreeId, environmentId)
}

/** A desktop editor view's file as its server knows it: owned by no environment. */
export function serverEditorViewFile(file: LayoutEditorView['file']): LayoutEditorView['file'] {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return file
  }
  const { runtimeEnvironmentId: _desktopOwner, ...serverFile } = file
  return serverFile
}

export function desktopEditorFile(
  file: PublishedEditorFile,
  environmentId: string
): PublishedEditorFile {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return file
  }
  // The server's SSH target names a host of the server's, never one of this desktop's.
  const { externalSshTargetId: _serverTarget, ...rest } = file
  return { ...rest, runtimeEnvironmentId: environmentId }
}

export function desktopEditorViewFile(
  file: LayoutEditorView['file'],
  environmentId: string
): LayoutEditorView['file'] {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return file
  }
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
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return fileId
  }
  const file = files.find(
    (candidate) =>
      ownedEditorFileId(candidate.filePath, worktreeId, candidate.runtimeEnvironmentId) === fileId
  )
  return file ? ownedEditorFileId(file.filePath, worktreeId, undefined) : fileId
}

export function serverEditorEntityId(entityId: string, layout: PublishedWorkspaceLayout): string {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return entityId
  }
  return serverEditorFileId(entityId, layout.worktreeId, layout.editorFiles)
}

function desktopPane(
  pane: PublishedPane,
  hostTabId: string,
  environmentId: string,
  handleOf: ServerTerminalHandleOf,
  awaitsHandle: AwaitsServerPaneHandle,
  usesFrameHandles: boolean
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
  if (usesFrameHandles) {
    if (rest.status !== undefined) {
      return rest
    }
    return awaitsHandle(hostTabId, pane.leafId) ? { status: 'starting', ...rest } : rest
  }
  const handle = handleOf(hostTabId, pane.leafId)
  // Why starting: the server's terminal exists, so the pane waits for its handle (holding typed keys) instead of
  // creating one. The server's own status (a sleeping pane whose terminal died) wins: it says how the pane starts.
  // The wait is bounded so a terminal that died without a status cannot hold the pane forever.
  if (handle) {
    return {
      ...rest,
      ptyId: toRemoteRuntimePtyId(handle, environmentId),
      ...(ptyGeneration !== undefined ? { ptyGeneration } : {})
    }
  }
  return awaitsHandle(hostTabId, pane.leafId) ? { status: 'starting', ...rest } : rest
}

function desktopTab(
  tab: PublishedTab,
  layout: PublishedWorkspaceLayout,
  host: ExecutionHostId,
  environmentId: string,
  handleOf: ServerTerminalHandleOf,
  awaitsHandle: AwaitsServerPaneHandle,
  usesFrameHandles: boolean
): PublishedTab {
  const terminal = tabIdRule(tab.kind) === 'terminal'
  return {
    ...tab,
    // The mirror names a terminal tab by its terminal's id alone, tab-bar entry included.
    id: terminal ? toWebTerminalSurfaceTabId(tab.entityId) : tab.id,
    entityId: terminal
      ? toWebTerminalSurfaceTabId(tab.entityId)
      : tab.kind === 'editor'
        ? desktopEditorEntityId(tab.entityId, layout, environmentId)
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
              desktopPane(
                pane,
                tab.entityId,
                environmentId,
                handleOf,
                awaitsHandle,
                usesFrameHandles
              )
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
  handleOf: ServerTerminalHandleOf = () => null,
  awaitsHandle: AwaitsServerPaneHandle = () => true,
  usesFrameHandles = false
): PublishedWorkspaceLayout {
  const host = toRuntimeExecutionHostId(environmentId)
  const terminalEntityByTabId = new Map(
    layout.tabs
      .filter((tab) => tabIdRule(tab.kind) === 'terminal')
      .map((tab) => [tab.id, tab.entityId])
  )
  const tabId = (id: string) => {
    const entityId = terminalEntityByTabId.get(id)
    return entityId === undefined ? id : toWebTerminalSurfaceTabId(entityId)
  }
  return {
    ...layout,
    groups: layout.groups.map((group) => ({ ...group, tabIds: group.tabIds.map(tabId) })),
    tabs: layout.tabs.map((tab) =>
      desktopTab(tab, layout, host, environmentId, handleOf, awaitsHandle, usesFrameHandles)
    ),
    editorFiles: layout.editorFiles.map((file) => desktopEditorFile(file, environmentId)),
    browserTabs: layout.browserTabs
  }
}

/** A desktop tab id as the server knows it. */
export function serverTabIdOf(desktopTabId: string): string {
  return isWebTerminalSurfaceTabId(desktopTabId) ? toHostSessionTabId(desktopTabId) : desktopTabId
}

/** Inverse desktop-to-server layout mapping; path-named editors return as server-owned file IDs. Clear pane handles: desktop binds them, server never accepts them. */
export function desktopLayoutForServer(layout: PublishedWorkspaceLayout): PublishedWorkspaceLayout {
  return {
    ...layout,
    groups: layout.groups.map((group) => ({ ...group, tabIds: group.tabIds.map(serverTabIdOf) })),
    tabs: layout.tabs.map((tab) => {
      tabIdRule(tab.kind)
      return {
        ...tab,
        id: serverTabIdOf(tab.id),
        entityId:
          tab.kind === 'editor'
            ? serverEditorEntityId(tab.entityId, layout)
            : tab.kind === 'diff'
              ? reownedDiffEditorFileId(tab.entityId, layout.worktreeId, undefined)
              : serverTabIdOf(tab.entityId),
        ...(tab.editorView
          ? { editorView: { ...tab.editorView, file: serverEditorViewFile(tab.editorView.file) } }
          : {}),
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        ...(tab.terminal
          ? {
              terminal: {
                ...tab.terminal,
                panes: tab.terminal.panes.map(
                  ({ ptyId: _handle, ptyGeneration: _g, terminalHandle: _th, ...pane }) => pane
                )
              }
            }
          : {})
      }
    }),
    editorFiles: layout.editorFiles.map(({ runtimeEnvironmentId: _env, ...file }) => file)
  }
}
