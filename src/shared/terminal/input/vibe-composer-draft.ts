import { COMPOSER_FRAME_LINE, type TerminalCursorContext } from './terminal-composer-draft'

// Vibe's composer is a `> ` row over a full-width rule, which the shared projection never reads (#56913).
const VIBE_PROMPT_ROW = /^\s*> ?(.*)$/

/** Vibe's composer text on the cursor row, '' when empty and null outside its composer. Callers scope to Vibe. */
export function readVibeComposerDraft(
  context: TerminalCursorContext | null | undefined
): string | null {
  if (!context) {
    return null
  }
  const text = VIBE_PROMPT_ROW.exec(context.rows.at(-1) ?? '')?.[1]
  if (text === undefined) {
    return null
  }
  // Why: Vibe leaves blank rows before its closing rule, and text typed below the chip must not read as the chip alone.
  const untilFrame = context.rowsBelow.slice(0, 4)
  const frameIndex = untilFrame.findIndex((row) => COMPOSER_FRAME_LINE.test(row))
  if (frameIndex === -1 || untilFrame.slice(0, frameIndex).some((row) => row.trim() !== '')) {
    return null
  }
  return text.trim()
}
