import { foldRepeatedEditorFile, holdsUnsavedText } from './repeated-editor-files'
import type { WorkspaceSessionState } from './workspace-session-state-types'

/** Preserve base-only drafts because no other channel can recover them. */
export function keepUnsavedDrafts(next: WorkspaceSessionState, base: WorkspaceSessionState): void {
  for (const [key, baseFiles] of Object.entries(base.openFilesByWorktree ?? {})) {
    const files = next.openFilesByWorktree?.[key] ?? []
    const drafts = new Map(baseFiles.filter(holdsUnsavedText).map((f) => [f.filePath, f]))
    if (files === baseFiles || drafts.size === 0) {
      continue
    }
    // A host entry with its own draft wins; a clean one yields to the base's draft for that path.
    const held = new Set(files.map((file) => file.filePath))
    const merged = [
      ...files.map((file) => {
        const draft = drafts.get(file.filePath)
        return draft && file.dirtyDraftContent === undefined
          ? foldRepeatedEditorFile(file, draft)
          : file
      }),
      ...[...drafts.values()].filter((file) => !held.has(file.filePath))
    ]
    next.openFilesByWorktree = { ...next.openFilesByWorktree, [key]: merged }
  }
}
