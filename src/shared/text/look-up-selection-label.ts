import { sliceAtCodeUnitLimit } from './surrogate-safe-text-slice'

const LOOK_UP_LABEL_MAX_CHARS = 32
const LOOK_UP_TEXT_MAX_CHARS = 256

/** Formats selected text for a macOS "Look Up" menu item, or null when empty. */
export function formatLookUpSelectionLabel(selection: string): string | null {
  const collapsed = selection.replace(/\s+/g, ' ').trim()
  if (collapsed.length === 0) {
    return null
  }
  return collapsed.length > LOOK_UP_LABEL_MAX_CHARS
    ? `${sliceAtCodeUnitLimit(collapsed, LOOK_UP_LABEL_MAX_CHARS - 1)}…`
    : collapsed
}

/** Normalizes and bounds text before selecting it in a temporary DOM anchor for Look Up. */
export function normalizeLookUpSelectionText(selection: string): string | null {
  const collapsed = selection.replace(/\s+/g, ' ').trim()
  if (collapsed.length === 0) {
    return null
  }
  return sliceAtCodeUnitLimit(collapsed, LOOK_UP_TEXT_MAX_CHARS)
}
