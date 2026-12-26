import { ruledEditorSpan } from './pi-composer'
import type { TerminalComposerDraft, TerminalCursorContext } from './terminal-composer-draft'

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

function hasPromptGlyph(row: string): boolean {
  return row.trimStart().startsWith(PROMPT_GLYPH)
}

function readEditor(
  context: TerminalCursorContext | null | undefined
): { top: number; bottom: number; text: string } | null {
  // The prompt row first: measuring the rules' widths is slow, and other agents have rules too.
  const span = context?.rows.some(hasPromptGlyph) ? ruledEditorSpan(context, isEditorRule) : null
  if (!context || !span) {
    return null
  }
  // Callers blank `afterCursor` to leave out what may be a suggestion; `typedRows` still holds it.
  const editorRows = context.afterCursor
    ? context.typedRows.slice(span.top + 1)
    : [...context.typedRows.slice(span.top + 1, -1), context.beforeCursor]
  const firstRow = editorRows[0].trimStart()
  if (!hasPromptGlyph(firstRow)) {
    return null
  }
  const placeholder =
    (context.afterCursorPlaceholderStyle === true ||
      context.afterCursor.trim() === STOCK_PLACEHOLDER) &&
    editorRows.length === 1 &&
    span.bottom === 0 &&
    context.beforeCursor.trim() === PROMPT_GLYPH
  const text = placeholder
    ? ''
    : [
        firstRow.slice(PROMPT_GLYPH.length),
        ...editorRows.slice(1),
        ...context.typedRowsBelow.slice(0, span.bottom)
      ]
        .map((row) => row.trim())
        .join('\n')
        .trim()
  return { ...span, text }
}

/** MiniMax Code's composer text: '' when empty or showing its placeholder, null outside its editor. */
export function readMiniMaxCodeComposerDraft(
  context: TerminalCursorContext | null | undefined
): string | null {
  return readEditor(context)?.text ?? null
}

/** MiniMax Code's draft where it hides the native cursor, known without the agent by its bold `›` and its
 *  painted caret. Null when the only text is right of the caret, since that may be a suggestion. */
export function detectHiddenCursorMiniMaxCodeDraft(
  context: TerminalCursorContext | null | undefined
): TerminalComposerDraft | null {
  const editor = context?.cursorInverse ? readEditor(context) : null
  if (
    !context ||
    !editor?.text ||
    !context.promptGlyphBoldRows[editor.top + 1] ||
    (editor.bottom === 0 && context.beforeCursor.trim() === PROMPT_GLYPH)
  ) {
    return null
  }
  const cursorRow = context.cursorViewportRow
  return {
    text: editor.text,
    promptRow: cursorRow - (context.rows.length - 1) + editor.top + 1,
    cursorRow,
    endRow: cursorRow + editor.bottom,
    promptGlyph: PROMPT_GLYPH
  }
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
