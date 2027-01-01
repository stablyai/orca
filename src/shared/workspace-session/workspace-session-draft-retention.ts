import { editorFileKey } from '../workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import { foldRepeatedEditorFile, holdsUnsavedText } from './repeated-editor-files'
import type { PersistedOpenFile, WorkspaceSessionState } from './workspace-session-state-types'

/** Preserve base-only drafts because no other channel can recover them. */
export function keepUnsavedDrafts(next: WorkspaceSessionState, base: WorkspaceSessionState): void {
  const restored: [string, PersistedOpenFile[]][] = []
  for (const [key, baseFiles] of Object.entries(base.openFilesByWorktree ?? {})) {
    const files = next.openFilesByWorktree?.[key] ?? []
    if (files === baseFiles) {
      continue
    }
    const unsaved = baseFiles.filter(holdsUnsavedText)
    if (unsaved.length === 0) {
      continue
    }
    const drafts = new Map<string, PersistedOpenFile>()
    for (const file of unsaved) {
      const fileKey = editorFileKey(file)
      const prior = drafts.get(fileKey)
      drafts.set(fileKey, prior ? foldRepeatedEditorFile(prior, file) : file)
    }
    // A host entry with its own draft wins; a clean one yields to the base's draft for that owner and path.
    const held = new Set(files.map(editorFileKey))
    const merged = [
      ...files.map((file) => {
        const draft = drafts.get(editorFileKey(file))
        return draft && file.dirtyDraftContent === undefined
          ? foldRepeatedEditorFile(file, draft)
          : file
      }),
      ...[...drafts.entries()].filter(([fileKey]) => !held.has(fileKey)).map(([, file]) => file)
    ]
    restored.push([key, merged])
  }
  if (restored.length > 0) {
    next.openFilesByWorktree = { ...next.openFilesByWorktree, ...Object.fromEntries(restored) }
  }
}
