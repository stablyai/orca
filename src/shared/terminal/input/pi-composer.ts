import { terminalDisplayWidth } from '../display-width/terminal-display-width'
import type { TerminalCursorContext } from './terminal-composer-draft'

// Why: Pi draws no prompt glyph. Its editor is the rows between two full-width `─` rules. Text can sit
// inside a rule: `↑ N more` / `↓ N more` when scrolled, and Pi's working, retry or compaction status
// (`── ⠋ Working... ───`) in the top rule. Pi shows no placeholder, so any undimmed text between the
// rules is the user's draft. No regex: esbuild keeps `─` in regex literals, breaking the ASCII orcad bundle.
function piRuleWidth(row: string | undefined): number {
  const trimmed = row?.trimEnd() ?? ''
  return trimmed.startsWith('─') && trimmed.endsWith('─') ? terminalDisplayWidth(trimmed) : 0
}

/** The rows between Pi's rules, cursor-anchored. A draft row can look like a rule (`intro`, `──────`,
 *  `rest`), so only a rule as wide as the one closing the editor from below bounds it. */
function piEditorSpan(context: TerminalCursorContext): { top: number; bottom: number } | null {
  let width = 0
  const bottom = context.rowsBelow.findIndex((row) => {
    width = piRuleWidth(row)
    return width > 0
  })
  if (bottom === -1) {
    return null
  }
  const cursorIndex = context.rows.length - 1
  let top = cursorIndex
  while (top >= 0 && piRuleWidth(context.rows[top]) < width) {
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
  const span = piEditorSpan(context)
  if (!span) {
    return null
  }
  const lines: string[] = []
  for (let i = span.top + 1; i < context.typedRows.length; i++) {
    lines.push(context.typedRows[i]!.trim())
  }
  for (let i = 0; i < Math.min(span.bottom, context.typedRowsBelow.length); i++) {
    lines.push(context.typedRowsBelow[i]!.trim())
  }
  return lines.join('\n').trim()
}

/** Whether Pi's editor shows a typed draft, so mail must wait. False when the cursor is not between
 *  two of Pi's editor rules. Callers check that Pi is the pane's agent. */
export function piComposerHoldsDraft(context: TerminalCursorContext): boolean {
  if (!context) {
    return false
  }
  const span = piEditorSpan(context)
  if (!span) {
    return false
  }
  for (let i = span.top + 1; i < context.typedRows.length; i++) {
    if (/\S/.test(context.typedRows[i]!)) {
      return true
    }
  }
  for (let i = 0; i < Math.min(span.bottom, context.typedRowsBelow.length); i++) {
    if (/\S/.test(context.typedRowsBelow[i]!)) {
      return true
    }
  }
  return false
}
