import { terminalDisplayWidth } from '../display-width/terminal-display-width'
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
  if (!context) {
    return null
  }
  const bottom = context.rowsBelow.findIndex(isEditorRule)
  if (bottom === -1) {
    return null
  }
  // A typed row of dashes stays narrower than the rules, which span the editor's padding too.
  const width = terminalDisplayWidth((context.rowsBelow[bottom] ?? '').trimEnd())
  const cursorIndex = context.rows.length - 1
  let top = cursorIndex
  while (
    top >= 0 &&
    !(
      isEditorRule(context.rows[top]) &&
      terminalDisplayWidth((context.rows[top] ?? '').trimEnd()) >= width
    )
  ) {
    top -= 1
  }
  const stripPrompt = (row: string): string | null => {
    const trimmed = row.trimStart()
    return trimmed.startsWith(PROMPT_GLYPH) ? trimmed.slice(PROMPT_GLYPH.length) : null
  }
  const firstRow =
    top === -1 || top === cursorIndex ? null : stripPrompt(context.typedRows[top + 1] ?? '')
  if (firstRow === null) {
    return null
  }
  const placeholder =
    (context.afterCursorPlaceholderStyle === true ||
      context.afterCursor.trim() === STOCK_PLACEHOLDER) &&
    top === cursorIndex - 1 &&
    bottom === 0 &&
    stripPrompt(context.beforeCursor)?.trim() === ''
  if (placeholder) {
    return ''
  }
  return [firstRow, ...context.typedRows.slice(top + 2), ...context.typedRowsBelow.slice(0, bottom)]
    .map((row) => row.trim())
    .join('\n')
    .trim()
}
