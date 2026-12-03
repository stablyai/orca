import type { TerminalCursorContext } from './terminal-composer-draft'

// Why: Antigravity draws ASCII `>` between full-width `─` rules, which the shared `❯`/`›`/`»`
// composer reader skips. No non-ASCII regex so the orcad bundle stays ASCII-only.
const MODE_HINT_RE = /^>\s+[a-z][a-z-]*\s+mode:\s/i

function isAntigravityComposerRule(row: string | undefined): boolean {
  const trimmed = row?.trim() ?? ''
  if (trimmed.length < 8) {
    return false
  }
  for (let index = 0; index < trimmed.length; index += 1) {
    if (trimmed[index] !== '─') {
      return false
    }
  }
  return true
}

function hasAntigravityCaret(row: string | undefined): boolean {
  const trimmed = row?.trimStart() ?? ''
  return trimmed === '>' || trimmed.startsWith('> ') || trimmed.startsWith('>\t')
}

/** Whether Antigravity's `>` composer shows a typed draft, so mail must wait. False when the cursor
 *  is outside its framed `>` composer. Callers check that Antigravity is the pane's agent. */
export function antigravityComposerHoldsDraft(context: TerminalCursorContext): boolean {
  const cursorIndex = context.rows.length - 1
  let top = cursorIndex
  while (top >= 0 && !isAntigravityComposerRule(context.rows[top])) {
    top -= 1
  }
  const bottom = context.rowsBelow.findIndex(isAntigravityComposerRule)
  if (
    top === -1 ||
    top === cursorIndex ||
    bottom === -1 ||
    !hasAntigravityCaret(context.rows[top + 1])
  ) {
    return false
  }
  const hasContinuation =
    context.typedRows.slice(top + 2).some((row) => row.trim() !== '') ||
    context.typedRowsBelow.slice(0, bottom).some((row) => row.trim() !== '')
  if (hasContinuation) {
    return true
  }
  const firstTyped = (context.typedRows[top + 1] ?? '').trimStart()
  const afterCaret = firstTyped.startsWith('>') ? firstTyped.slice(1).trim() : firstTyped.trim()
  if (!afterCaret) {
    return false
  }
  // An un-dimmed mode placeholder keeps the cursor right at `>`; a verbatim typed draft moves it past.
  return !(
    cursorIndex === top + 1 &&
    bottom === 0 &&
    context.beforeCursor.trim() === '>' &&
    MODE_HINT_RE.test(firstTyped)
  )
}
