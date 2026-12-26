import type { PersistedOpenFile } from './workspace-session-state-types'

/** One unsaved text a removal dialog named and the user confirmed discarding. */
export type ConfirmedDraft = { filePath: string; text: string }

/** Whether dropping this record would lose a text the user did not confirm. */
export function holdsUnsavedTextExcept(
  { strandedDrafts = [], ...file }: PersistedOpenFile,
  confirmed: readonly ConfirmedDraft[]
): boolean {
  return [file, ...strandedDrafts].some(
    ({ filePath, dirtyDraftContent }) =>
      dirtyDraftContent !== undefined &&
      !confirmed.some((draft) => draft.filePath === filePath && draft.text === dirtyDraftContent)
  )
}
