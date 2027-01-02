import { PASTED_TEXT_LINES_PLACEHOLDER } from '../../agent-launch/startup/claude-pasted-text-chip'
import type { TerminalCursorContext } from './terminal-composer-draft'

export const CURSOR_AGENT_EMPTY_PROMPTS = [
  'Plan, search, build anything',
  'Add a follow-up',
  'Add a follow-up \u2014 /plan to review and build'
] as const

// Cursor Agent leads its borderless composer with `\u2192` and parks a hidden cursor below it, so the
// bottom-most such row is the composer.
const CURSOR_AGENT_COMPOSER_PREFIX = new RegExp(String.raw`^\s*\u2192 `)
// Shown beside an empty prompt only.
const CURSOR_AGENT_STOP_HINT = /\s+ctrl\+c to stop\s*$/

/** The paste chip held alone in Cursor Agent's composer (#20695). Callers scope to Cursor. */
export function readCursorAgentPasteDraft(lines: readonly string[]): string | null {
  const composerRow = lines.findLast((line) => CURSOR_AGENT_COMPOSER_PREFIX.test(line)) ?? ''
  const draft = composerRow.replace(CURSOR_AGENT_COMPOSER_PREFIX, '').trim()
  return PASTED_TEXT_LINES_PLACEHOLDER.test(draft) ? draft : null
}

/** Unsent text in Cursor Agent's composer: '' when empty, null when no composer shows. */
export function readCursorAgentTypedDraft(context: TerminalCursorContext | null): string | null {
  const row = context?.rows.findLastIndex((line) => CURSOR_AGENT_COMPOSER_PREFIX.test(line)) ?? -1
  if (!context || row === -1) {
    return null
  }
  const readRow = (line = ''): string => line.replace(CURSOR_AGENT_COMPOSER_PREFIX, '').trim()
  const shown = readRow(context.rows[row].replace(CURSOR_AGENT_STOP_HINT, ''))
  const typed = readRow(context.typedRows[row])
  // The caret leaves an empty prompt's first letter undimmed, and NO_COLOR leaves all of it so.
  const isEmptyPrompt = CURSOR_AGENT_EMPTY_PROMPTS.some(
    (prompt) => prompt === shown || (prompt.startsWith(shown) && typed.length < shown.length)
  )
  return isEmptyPrompt ? '' : (readCursorAgentPasteDraft(context.rows) ?? typed)
}
