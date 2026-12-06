const MIB = 1024 * 1024

/**
 * Notebooks keep cell outputs in the file, so they outgrow the 50 MiB text-file limit.
 * Why 128 MiB: a notebook decoded as two-byte text peaks near 1.6 GB of renderer heap at
 * 256 MiB while it is parsed and re-serialized for an edit; half that leaves room under the
 * renderer's 4 GiB heap.
 */
export const MAX_NOTEBOOK_FILE_SIZE = 128 * MIB

/**
 * UTF-16 units, as the text editor holds them: the most any file under the 50 MiB text-file
 * limit can decode to. A notebook's raw JSON past it stays out of text editors.
 */
export const MAX_NOTEBOOK_SOURCE_VIEW_CHARS = 50 * MIB

/** A notebook this large opens only in the notebook view, never as raw JSON in a text editor. */
export function isNotebookTextTooLarge(text: string | undefined): boolean {
  return (text?.length ?? 0) > MAX_NOTEBOOK_SOURCE_VIEW_CHARS
}

/**
 * Source is off once the text read from disk is past the limit, unless the tab is in Source with
 * unsaved edits: those stay where they are written until they are saved or discarded.
 */
export function isNotebookSourceUnavailable(
  loadedText: string | undefined,
  hasUnsavedSourceEdits: boolean
): boolean {
  return isNotebookTextTooLarge(loadedText) && !hasUnsavedSourceEdits
}

/** A read-only tab shows a notebook only as raw JSON, so it keeps the text-file limit. */
export function assertReadOnlyNotebookFits(
  filePath: string,
  read: { content: string; readOnly?: boolean },
  tabReadOnly: boolean | undefined
): void {
  const { content } = read
  if (
    (tabReadOnly === true || read.readOnly === true) &&
    isNotebookFilePath(filePath) &&
    content.length > MAX_NOTEBOOK_SOURCE_VIEW_CHARS
  ) {
    throw new Error(
      `File too large: ${(content.length / MIB).toFixed(1)}MB exceeds ${MAX_NOTEBOOK_SOURCE_VIEW_CHARS / MIB}MB limit`
    )
  }
}

export function isNotebookFilePath(filePath: string): boolean {
  return filePath.toLowerCase().endsWith('.ipynb')
}

const NOTEBOOK_TOO_LARGE_PATTERN =
  /^Notebook too large to open: (\d+(?:\.\d)?)MB exceeds (\d+)MB limit$/

/** Plain English so `isFileTooLargeMessage` and logs still read it; the editor localizes it. */
export function notebookTooLargeMessage(size: number): string {
  return `Notebook too large to open: ${(size / MIB).toFixed(1)}MB exceeds ${MAX_NOTEBOOK_FILE_SIZE / MIB}MB limit`
}

export function parseNotebookTooLargeMessage(
  message: string
): { sizeMb: string; limitMb: string } | null {
  const match = NOTEBOOK_TOO_LARGE_PATTERN.exec(message)
  return match ? { sizeMb: match[1], limitMb: match[2] } : null
}

const NOTEBOOK_TOO_LARGE_TO_SAVE_PATTERN =
  /Notebook too large to save: (\d+(?:\.\d)?)MB exceeds (\d+)MB limit$/

/** Orca refuses to write a notebook it would then refuse to open. */
export function notebookTooLargeToSaveMessage(bytes: number): string {
  return `Notebook too large to save: ${(bytes / MIB).toFixed(1)}MB exceeds ${MAX_NOTEBOOK_FILE_SIZE / MIB}MB limit`
}

/** Matches through an IPC or RPC error prefix. */
export function parseNotebookTooLargeToSaveMessage(
  message: string
): { sizeMb: string; limitMb: string } | null {
  const match = NOTEBOOK_TOO_LARGE_TO_SAVE_PATTERN.exec(message)
  return match ? { sizeMb: match[1], limitMb: match[2] } : null
}
