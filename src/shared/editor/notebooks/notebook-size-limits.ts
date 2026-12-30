// Why: outputs push notebooks past the text limit; only the notebook view, which bounds its drawing, opts in.
export const MAX_NOTEBOOK_FILE_BYTES = 128 * 1024 * 1024

/** 50 Mi UTF-16 characters, not bytes: where raw-text views of a notebook (Source, text plugin
 *  editors, conflict review) stop. A file of 50 MiB or less never holds more characters than that. */
export const NOTEBOOK_RAW_TEXT_MAX_CHARS = 50 * 1024 * 1024
