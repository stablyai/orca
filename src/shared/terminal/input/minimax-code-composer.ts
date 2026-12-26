import { ruledEditorSpan } from './pi-composer'
import type { TerminalCursorContext } from './terminal-composer-draft'

// Why: MiniMax Code's editor is Pi's, framed by two indented full-width `─` rules, its first row led
// by a bold `›`. An empty editor paints a placeholder (stock wording, a prompt suggestion or a side
// question hint) from the cursor in a set color, undimmed where the terminal has colors, so mostly that
// style tells it from typed text; without colors (NO_COLOR) only the stock wording can.
// No regex: esbuild keeps `─` in regex literals, breaking the ASCII orcad bundle.
const PROMPT_GLYPH = '›'
const STOCK_PLACEHOLDER = 'Ask Mcode to do anything'

function isEditorRule(row: string | undefined): boolean {
  const trimmed = row?.trim() ?? ''
  return trimmed.startsWith('─') && trimmed.endsWith('─')
}

/** MiniMax Code's composer text: '' when empty or showing its placeholder, null outside its editor. */
export function readMiniMaxCodeComposerDraft(
  context: TerminalCursorContext | null | undefined
): string | null {
  const span = context ? ruledEditorSpan(context, isEditorRule) : null
  if (!context || !span) {
    return null
  }
  // Callers blank `afterCursor` to leave out what may be a suggestion; `typedRows` still holds it.
  const editorRows = context.afterCursor
    ? context.typedRows.slice(span.top + 1)
    : [...context.typedRows.slice(span.top + 1, -1), context.beforeCursor]
  const firstRow = editorRows[0].trimStart()
  if (!firstRow.startsWith(PROMPT_GLYPH)) {
    return null
  }
  const placeholder =
    (context.afterCursorPlaceholderStyle === true ||
      context.afterCursor.trim() === STOCK_PLACEHOLDER) &&
    editorRows.length === 1 &&
    span.bottom === 0 &&
    context.beforeCursor.trim() === PROMPT_GLYPH
  if (placeholder) {
    return ''
  }
  return [
    firstRow.slice(PROMPT_GLYPH.length),
    ...editorRows.slice(1),
    ...context.typedRowsBelow.slice(0, span.bottom)
  ]
    .map((row) => row.trim())
    .join('\n')
    .trim()
}

/** Whether a style-less projected draft (a provider snapshot's) is MiniMax Code text the user typed. The
 *  generic reader keeps the editor's closing rule; only the stock placeholder is known without styles. */
export function miniMaxCodeProjectedDraftHolds(draft: string | undefined): boolean {
  const rows = (draft ?? '').split('\n')
  while (rows.length > 0 && isEditorRule(rows.at(-1))) {
    rows.pop()
  }
  const text = rows.join('\n').trim()
  return text !== '' && text !== STOCK_PLACEHOLDER
}
