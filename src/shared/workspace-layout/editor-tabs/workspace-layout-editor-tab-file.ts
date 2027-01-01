// The window uses bare file paths or owner-qualified IDs for contested, floating or moved files.

import { ownedEditorFileId } from '../../workspace-session/workspace-session-pane-ownership'
import type { LayoutEditorFile } from '../workspace-layout-model'

type FileOwner = Pick<LayoutEditorFile, 'filePath' | 'runtimeEnvironmentId' | 'executionHostId'>

export function editorTabShowsFile(entityId: string, file: FileOwner, worktreeId: string): boolean {
  return (
    entityId === file.filePath ||
    (entityId.startsWith('editor:') &&
      entityId ===
        ownedEditorFileId(
          file.filePath,
          worktreeId,
          file.runtimeEnvironmentId,
          file.executionHostId
        ))
  )
}

export function editorFileKey(file: FileOwner): string {
  // These maps are workspace-scoped, including during cross-workspace moves; omit worktree from their internal keys.
  return ownedEditorFileId(file.filePath, '', file.runtimeEnvironmentId, file.executionHostId)
}

export function sameEditorFile(a: FileOwner, b: FileOwner): boolean {
  return editorFileKey(a) === editorFileKey(b)
}

/** Whether an editor file id (a bare path or an owned id) names one of the workspace's records. */
export function holdsEditorFileId(
  workspace: { worktreeId: string; editorFiles?: readonly FileOwner[] },
  fileId: string
): boolean {
  const files = workspace.editorFiles
  if (!files || files.length === 0) {
    return false
  }
  const index = getEditorFileIndex(files, workspace.worktreeId)
  if (index.byFilePath.has(fileId)) {
    return true
  }
  return fileId.startsWith('editor:') && ensureOwnedIndex(index, files).byOwnedId.has(fileId)
}

type EditorWorkspace<F> = {
  worktreeId: string
  tabs: readonly { entityId: string }[]
  editorFiles?: readonly F[]
}

type EditorFileIndex = {
  readonly worktreeId: string
  readonly length: number
  readonly byFilePath: Map<string, number[]>
  byOwnedId: Map<string, number[]> | null
  ownedIds: string[] | null
}

const editorFileIndexCache = new WeakMap<readonly FileOwner[], EditorFileIndex>()
const tabEntityIdCache = new WeakMap<
  readonly { entityId: string }[],
  { readonly length: number; readonly ids: ReadonlySet<string> }
>()

function pushIndex(map: Map<string, number[]>, key: string, index: number): void {
  const existing = map.get(key)
  if (existing) {
    existing.push(index)
  } else {
    map.set(key, [index])
  }
}

function getEditorFileIndex(files: readonly FileOwner[], worktreeId: string): EditorFileIndex {
  const cached = editorFileIndexCache.get(files)
  if (cached && cached.worktreeId === worktreeId && cached.length === files.length) {
    return cached
  }
  const byFilePath = new Map<string, number[]>()
  for (let i = 0; i < files.length; i++) {
    pushIndex(byFilePath, files[i]!.filePath, i)
  }
  const index: EditorFileIndex = {
    worktreeId,
    length: files.length,
    byFilePath,
    byOwnedId: null,
    ownedIds: null
  }
  editorFileIndexCache.set(files, index)
  return index
}

function ensureOwnedIndex(
  index: EditorFileIndex,
  files: readonly FileOwner[]
): { byOwnedId: Map<string, number[]>; ownedIds: string[] } {
  if (index.byOwnedId && index.ownedIds) {
    return { byOwnedId: index.byOwnedId, ownedIds: index.ownedIds }
  }
  const byOwnedId = new Map<string, number[]>()
  const ownedIds: string[] = []
  for (let i = 0; i < files.length; i++) {
    const file = files[i]!
    const owned = ownedEditorFileId(
      file.filePath,
      index.worktreeId,
      file.runtimeEnvironmentId,
      file.executionHostId
    )
    ownedIds.push(owned)
    pushIndex(byOwnedId, owned, i)
  }
  index.byOwnedId = byOwnedId
  index.ownedIds = ownedIds
  return { byOwnedId, ownedIds }
}

function tabEntityIds(tabs: readonly { entityId: string }[]): ReadonlySet<string> {
  const cached = tabEntityIdCache.get(tabs)
  if (cached && cached.length === tabs.length) {
    return cached.ids
  }
  const ids = new Set(tabs.map((tab) => tab.entityId))
  tabEntityIdCache.set(tabs, { length: tabs.length, ids })
  return ids
}

/** The record an editor tab shows; a bare path skips owned-id tabs' records. */
export function editorTabFile<F extends FileOwner>(
  workspace: EditorWorkspace<F>,
  entityId: string
): F | undefined {
  const indices = editorTabFileIndices(workspace, entityId)
  return indices.length > 0 ? workspace.editorFiles?.[indices[0]!] : undefined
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
    const owned = ownedEditorFileId(
      file.filePath,
      workspace.worktreeId,
      file.runtimeEnvironmentId,
      file.executionHostId
    )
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
function editorTabFileIndices<F extends FileOwner>(
  workspace: EditorWorkspace<F>,
  entityId: string
): readonly number[] {
  const files = workspace.editorFiles
  if (!files || files.length === 0) {
    return []
  }
  const index = getEditorFileIndex(files, workspace.worktreeId)
  const byPath = index.byFilePath.get(entityId)
  let shown: readonly number[] | undefined = byPath
  if (entityId.startsWith('editor:')) {
    const { byOwnedId } = ensureOwnedIndex(index, files)
    const byOwned = byOwnedId.get(entityId)
    shown =
      byPath && byOwned
        ? [...new Set([...byPath, ...byOwned])].sort((a, b) => a - b)
        : (byOwned ?? byPath)
  }
  if (!shown || shown.length < 2) {
    return shown ?? []
  }
  const { ownedIds } = ensureOwnedIndex(index, files)
  const ids = tabEntityIds(workspace.tabs)
  const unclaimed = shown.filter((i) => !ids.has(ownedIds[i]!))
  return unclaimed.length > 0 ? unclaimed : shown
}

/** Whether a record stays once `entityId`'s last tab closed: not that tab's, or another tab's too. */
export function keptAfterEditorClose<F extends FileOwner>(
  before: EditorWorkspace<F>,
  after: { tabs: readonly { entityId: string }[] },
  entityId: string
): (file: F) => boolean {
  const files = before.editorFiles
  if (!files || files.length === 0) {
    return () => true
  }
  const closedIndices = editorTabFileIndices(before, entityId)
  if (closedIndices.length === 0) {
    return () => true
  }
  const closed = new Set(closedIndices.map((i) => files[i]!))
  const shown = new Set<F>()
  for (const tab of after.tabs) {
    for (const i of editorTabFileIndices(before, tab.entityId)) {
      const file = files[i]!
      if (closed.has(file)) {
        shown.add(file)
      }
    }
    if (shown.size === closed.size) {
      break
    }
  }
  return (file) => !closed.has(file) || shown.has(file)
}

/** Whether another non-preview editor tab in the workspace holds the same file record as `tabId`. */
export function hasOtherEditorView<F extends FileOwner>(
  workspace: {
    worktreeId: string
    tabs: readonly { id: string; entityId: string; kind?: string; contentType?: string }[]
    editorFiles?: readonly F[]
    editorViews?: Readonly<Record<string, { view: { mode: string } }>>
  },
  tabId: string,
  entityId: string
): boolean {
  const file = editorTabFile(workspace, entityId)
  if (!file) {
    return false
  }
  return workspace.tabs.some(
    (entry) =>
      entry.id !== tabId &&
      (entry.kind === 'editor' || entry.contentType === 'editor') &&
      workspace.editorViews?.[entry.id]?.view.mode !== 'markdown-preview' &&
      editorTabNamesFile(workspace, entry.entityId, file)
  )
}
