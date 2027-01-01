import { editorFileKey } from '../workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import {
  omitStoredFields,
  pickStoredFields
} from '../workspace-layout/persistence/stored-record-fields'
import type { PersistedOpenFile } from './workspace-session-state-types'

/** Whether dropping this record would lose text saved nowhere else. */
export function holdsUnsavedText(
  file: Pick<PersistedOpenFile, 'dirtyDraftContent' | 'strandedDrafts'>
): boolean {
  return file.dirtyDraftContent !== undefined || Boolean(file.strandedDrafts?.length)
}

/** Every unsaved text these records hold, one record each; read-only tabs never restore a draft. */
export function unsavedDraftFiles(files: readonly PersistedOpenFile[]): PersistedOpenFile[] {
  return files.flatMap(({ strandedDrafts = [], ...file }) =>
    file.readOnly !== true && file.dirtyDraftContent !== undefined
      ? [file, ...strandedDrafts]
      : strandedDrafts
  )
}

/** One record for both: a different unsaved text is stranded on the kept one, never dropped. */
export function foldRepeatedEditorFile(
  held: PersistedOpenFile,
  repeat: PersistedOpenFile
): PersistedOpenFile {
  // A clean tab must not displace the only unsaved copy, but another host's text is not its own.
  const repeatWins =
    held.readOnly !== true &&
    held.dirtyDraftContent === undefined &&
    repeat.readOnly !== true &&
    repeat.dirtyDraftContent !== undefined &&
    held.externalSshTargetId === repeat.externalSshTargetId &&
    held.executionHostId === repeat.executionHostId
  const { strandedDrafts: _stranded, ...kept } = repeatWins ? repeat : held
  const texts = new Set([kept.readOnly === true ? undefined : kept.dirtyDraftContent])
  const strandedDrafts = unsavedDraftFiles([held, repeat]).filter(({ dirtyDraftContent }) => {
    const isNew = !texts.has(dirtyDraftContent)
    texts.add(dirtyDraftContent)
    return isNew
  })
  return strandedDrafts.length > 0 ? { ...kept, strandedDrafts } : kept
}

/** Main keys drafts by file, so a workspace holds one record per file; a repeat's other unsaved text travels on it. */
export function foldRepeatedEditorFiles(files: PersistedOpenFile[]): PersistedOpenFile[] {
  if (new Set(files.map((file) => file.filePath)).size === files.length) {
    return files
  }
  const kept = new Map<string, PersistedOpenFile>()
  for (const file of files) {
    const key = editorFileKey(file)
    const held = kept.get(key)
    kept.set(key, held ? foldRepeatedEditorFile(held, file) : file)
  }
  return kept.size === files.length ? files : [...kept.values()]
}

/** `tab` holding unsaved texts another copy of its file held; they save where `tab` does. */
export function withUnsavedTexts(
  tab: PersistedOpenFile,
  texts: readonly PersistedOpenFile[]
): PersistedOpenFile {
  const writable = omitStoredFields(tab, [
    'dirtyDraftContent',
    'lastKnownDiskSignature',
    'strandedDrafts',
    'readOnly'
  ])
  return texts
    .map((text) => ({
      ...writable,
      ...pickStoredFields(text, [
        'dirtyDraftContent',
        'lastKnownDiskSignature',
        'externalSshTargetId'
      ])
    }))
    .reduce(foldRepeatedEditorFile, tab)
}
