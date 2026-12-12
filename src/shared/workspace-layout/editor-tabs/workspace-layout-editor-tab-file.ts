// The window uses bare file paths or owner-qualified IDs for contested, floating or moved files.

import { ownedEditorFileId } from '../../workspace-session/workspace-session-pane-ownership'
import type { LayoutEditorFile } from '../workspace-layout-model'

type FileOwner = Pick<LayoutEditorFile, 'filePath' | 'runtimeEnvironmentId'>

export function editorTabShowsFile(entityId: string, file: FileOwner, worktreeId: string): boolean {
  return (
    entityId === file.filePath ||
    entityId === ownedEditorFileId(file.filePath, worktreeId, file.runtimeEnvironmentId)
  )
}

export function editorFileKey(file: FileOwner): string {
  // These maps are workspace-scoped, including during cross-workspace moves; omit worktree from their internal keys.
  return ownedEditorFileId(file.filePath, '', file.runtimeEnvironmentId)
}

export function sameEditorFile(a: FileOwner, b: FileOwner): boolean {
  return editorFileKey(a) === editorFileKey(b)
}

/** Whether an editor file id (a bare path or an owned id) names one of the workspace's records. */
export function holdsEditorFileId(
  workspace: { worktreeId: string; editorFiles?: readonly FileOwner[] },
  fileId: string
): boolean {
  return (
    workspace.editorFiles?.some((file) => editorTabShowsFile(fileId, file, workspace.worktreeId)) ??
    false
  )
}

type EditorWorkspace<F> = {
  worktreeId: string
  tabs: readonly { entityId: string }[]
  editorFiles?: readonly F[]
}

/** The record an editor tab shows; in a layout-owner build a bare path skips owned-id tabs' records. */
export function editorTabFile<F extends FileOwner>(
  workspace: EditorWorkspace<F>,
  entityId: string
): F | undefined {
  return editorTabFiles(workspace, entityId)[0]
}

/** Whether an editor file id names this record, as `editorTabFile` resolves it. */
export function editorTabNamesFile<F extends FileOwner>(
  workspace: EditorWorkspace<F>,
  entityId: string,
  file: F
): boolean {
  return editorTabFile(workspace, entityId) === file
}

/** Index a workspace's editor files once so resolving many tab entityIds stays O(tabs + files). */
export function createEditorTabFileResolver<F extends FileOwner>(
  workspace: EditorWorkspace<F>
): (entityId: string) => F | undefined {
  const files = workspace.editorFiles
  if (!files || files.length === 0) {
    return () => undefined
  }
  const byEntityId = new Map<string, F[]>()
  const ownedIdByFile = new Map<F, string>()
  const add = (key: string, file: F): void => {
    const existing = byEntityId.get(key)
    if (existing) {
      existing.push(file)
    } else {
      byEntityId.set(key, [file])
    }
  }
  for (const file of files) {
    add(file.filePath, file)
    const owned = ownedEditorFileId(file.filePath, workspace.worktreeId, file.runtimeEnvironmentId)
    ownedIdByFile.set(file, owned)
    if (owned !== file.filePath) {
      add(owned, file)
    }
  }
  let tabIds: Set<string> | null = null
  return (entityId: string): F | undefined => {
    const shown = byEntityId.get(entityId)
    if (!shown || shown.length === 0) {
      return undefined
    }
    if (shown.length < 2) {
      return shown[0]
    }
    tabIds ??= new Set(workspace.tabs.map((tab) => tab.entityId))
    for (const file of shown) {
      if (!tabIds.has(ownedIdByFile.get(file)!)) {
        return file
      }
    }
    return shown[0]
  }
}

/** A bare path belongs to only one owner; among matching records, skip those already claimed by an owned-ID tab. */
function editorTabFiles<F extends FileOwner>(workspace: EditorWorkspace<F>, entityId: string): F[] {
  const shown = (workspace.editorFiles ?? []).filter((file) =>
    editorTabShowsFile(entityId, file, workspace.worktreeId)
  )
  if (shown.length < 2) {
    return shown
  }
  const ids = new Set(workspace.tabs.map((tab) => tab.entityId))
  const unclaimed = shown.filter(
    (file) =>
      !ids.has(ownedEditorFileId(file.filePath, workspace.worktreeId, file.runtimeEnvironmentId))
  )
  return unclaimed.length > 0 ? unclaimed : shown
}

/** Whether a record stays once `entityId`'s last tab closed: not that tab's, or another tab's too. */
export function keptAfterEditorClose<F extends FileOwner>(
  before: EditorWorkspace<F>,
  after: { tabs: readonly { entityId: string }[] },
  entityId: string
): (file: F) => boolean {
  const closed = new Set(editorTabFiles(before, entityId))
  const shown = new Set(after.tabs.flatMap((tab) => editorTabFiles(before, tab.entityId)))
  return (file) => !closed.has(file) || shown.has(file)
}
