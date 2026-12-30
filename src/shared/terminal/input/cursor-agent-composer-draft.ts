import { PASTED_TEXT_LINES_PLACEHOLDER } from '../../agent-launch/startup/claude-pasted-text-chip'

// Cursor Agent leads its borderless composer with `\u2192` and parks a hidden cursor below it, so the
// bottom-most such row is the composer.
const CURSOR_AGENT_COMPOSER_PREFIX = new RegExp(String.raw`^\s*\u2192 `)

/** The paste chip held alone in Cursor Agent's composer (#20695). Callers scope to Cursor. */
export function readCursorAgentPasteDraft(lines: readonly string[]): string | null {
  const composerRow = lines.findLast((line) => CURSOR_AGENT_COMPOSER_PREFIX.test(line)) ?? ''
  const draft = composerRow.replace(CURSOR_AGENT_COMPOSER_PREFIX, '').trim()
  return PASTED_TEXT_LINES_PLACEHOLDER.test(draft) ? draft : null
}
