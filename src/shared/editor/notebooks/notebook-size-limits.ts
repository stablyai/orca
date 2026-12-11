// Why: outputs push notebooks past the text limit; only the notebook view, which bounds its drawing, reads them.
export const MAX_NOTEBOOK_FILE_BYTES = 128 * 1024 * 1024

/** The text file limit: raw-text views (Source, read-only tabs, text plugin editors) stop here. */
export const NOTEBOOK_RAW_TEXT_MAX_CHARS = 50 * 1024 * 1024

/** Read-only tabs and tabless views (conflict review) show raw text, so they refuse a larger notebook. */
export function assertRawTextFits(
  file: { content: string; isBinary: boolean },
  rawOnly: boolean | undefined
): void {
  if (rawOnly && !file.isBinary && file.content.length > NOTEBOOK_RAW_TEXT_MAX_CHARS) {
    const mb = (file.content.length / 1024 / 1024).toFixed(1)
    throw new Error(`File too large: ${mb}MB exceeds 50MB limit`)
  }
}
