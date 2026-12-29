const EDITOR_RULER_COLUMN_MAX = 1000
const EDITOR_RULERS_MAX = 20

/** Settings can be edited by hand, so anything else must not reach Monaco. */
export function isEditorRulers(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length <= EDITOR_RULERS_MAX &&
    value.every(
      (column) => Number.isSafeInteger(column) && column >= 1 && column <= EDITOR_RULER_COLUMN_MAX
    )
  )
}

/** Reads typed columns such as "80, 120", or returns null when the text is anything else. */
export function parseEditorRulers(text: string): number[] | null {
  const columns = text.split(/[\s,]+/).filter(Boolean)
  if (!columns.every((column) => /^\d+$/.test(column))) {
    return null
  }
  const rulers = [...new Set(columns.map(Number))].sort((a, b) => a - b)
  return isEditorRulers(rulers) ? rulers : null
}
