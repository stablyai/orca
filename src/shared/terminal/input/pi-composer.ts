import { terminalDisplayWidth } from '../display-width/terminal-display-width'
import type { TerminalCursorContext } from './terminal-composer-draft'

// Why: Pi draws no prompt glyph. Its editor is the rows between two full-width `─` rules. Text can sit
// inside a rule: `↑ N more` / `↓ N more` when scrolled, and Pi's working, retry or compaction status
// (`── ⠋ Working... ───`) in the top rule. Pi shows no placeholder, so any undimmed text between the
// rules is the user's draft. No regex: esbuild keeps `─` in regex literals, breaking the ASCII orcad bundle.
function isPiEditorRule(row: string | undefined): boolean {
  const trimmed = row?.trimEnd() ?? ''
  return trimmed.startsWith('─') && trimmed.endsWith('─')
}

/** The rows between a Pi-style editor's rules, cursor-anchored. A draft row can look like a rule (`intro`,
 *  `──────`, `rest`), so only a rule as wide as the one closing the editor from below bounds it. */
export function ruledEditorSpan(
  context: TerminalCursorContext,
  isRule: (row: string | undefined) => boolean
): { top: number; bottom: number } | null {
  const bottom = context.rowsBelow.findIndex(isRule)
  if (bottom === -1) {
    return null
  }
  const width = terminalDisplayWidth((context.rowsBelow[bottom] ?? '').trimEnd())
  const cursorIndex = context.rows.length - 1
  let top = cursorIndex
  while (
    top >= 0 &&
    !(
      isRule(context.rows[top]) &&
      terminalDisplayWidth((context.rows[top] ?? '').trimEnd()) >= width
    )
  ) {
    top -= 1
  }
  return top === -1 || top === cursorIndex ? null : { top, bottom }
}

/** Pi's composer text: the typed rows between its editor rules, '' when empty and null outside Pi's editor. */
export function readPiComposerDraft(
  context: TerminalCursorContext | null | undefined
): string | null {
  if (!context) {
    return null
  }
  const span = ruledEditorSpan(context, isPiEditorRule)
  if (!span) {
    return null
  }
  return [...context.typedRows.slice(span.top + 1), ...context.typedRowsBelow.slice(0, span.bottom)]
    .map((row) => row.trim())
    .join('\n')
    .trim()
}

const EXTENSION_BOX_SIDES = ['|', '│', '┃', '▎', '▌', '▏']

/** Whether a Pi extension framed the editor with side lines and nothing is typed down to the cursor.
 *  A row the extension draws below it, such as the model, then only looks typed. */
export function isExtensionFramedPiComposerEmptyToCursor(context: TerminalCursorContext): boolean {
  const span = ruledEditorSpan(context, isPiEditorRule)
  return (
    span !== null &&
    context.rows.slice(span.top + 1).every((row) => EXTENSION_BOX_SIDES.includes(row.trim())) &&
    context.rowsBelow
      .slice(0, span.bottom)
      .every((row) => row.trim() === '' || EXTENSION_BOX_SIDES.includes(row.trimStart().charAt(0)))
  )
}

/** Whether Pi's editor shows a typed draft, so mail must wait. False when the cursor is not between
 *  two of Pi's editor rules. Callers check that Pi is the pane's agent. */
export function piComposerHoldsDraft(context: TerminalCursorContext): boolean {
  return Boolean(readPiComposerDraft(context))
}
