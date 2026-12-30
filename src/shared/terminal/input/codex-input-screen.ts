/** The key row of a Codex menu, question, text entry or pager. `? / esc close` is shortcut help, under a live composer. */
export const CODEX_MENU_KEY_ROW_RE =
  /(?<!\/ )\besc (?:(?:to )?(?:go back|back|cancel|close|skip)|browse prompts)\b|\benter to submit answer\b/i

const CODEX_PROMPT_ROW_RE = /^\s*›/
// A menu marks its selected choice with the same glyph: `› 1. Yes, proceed`. A lone glyph is a row the host blanked.
const CODEX_COMPOSER_ROW_RE = /^›\s+(?!\d+\.)\S/

/** Whether the last nonblank rows of a Codex screen prove its composer takes the input; false when they do not say. */
export function showsCodexComposer(rows: readonly string[]): boolean {
  const promptIndex = rows.findLastIndex((row) => CODEX_PROMPT_ROW_RE.test(row))
  if (promptIndex === -1 || !CODEX_COMPOSER_ROW_RE.test(rows[promptIndex])) {
    return false
  }
  // Joined, since a narrow screen wraps `esc to cancel` across rows.
  const live = rows
    .slice(promptIndex)
    .map((row) => row.trim())
    .join(' ')
  return !live.includes('│') && !CODEX_MENU_KEY_ROW_RE.test(live)
}
