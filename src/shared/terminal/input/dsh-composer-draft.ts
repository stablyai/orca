import type { TerminalComposerDraft, TerminalCursorContext } from './terminal-composer-draft'

// Why String.raw: the orcad bundle must stay ASCII, and the formatter unescapes regex literals.
// Why the label: dsh-tui 0.20 can show the session name as a ` name ` chip before `──╮`.
const DSH_COMPOSER_TOP = new RegExp(
  String.raw`^\s*\u256D(?:\u2500{8,}|\u2500+ .+ \u2500{2})\u256E\s*$`
)
const DSH_COMPOSER_BOTTOM = new RegExp(String.raw`^\s*\u2570\u2500{8,}\u256F\s*$`)
const DSH_LAUNCHPAD_ROW = new RegExp(String.raw`^\s*\u2502 \u276F `)
const DSH_LAUNCHPAD_RIGHT_EDGE = new RegExp(String.raw`\u2502\s*$`)
// Why the badge: vim mode paints `INSERT `/`NORMAL ` between `❯ ` and the draft.
const DSH_CHAT_PROMPT = new RegExp(String.raw`^\s*\u2338\s*\u276F\s?(?:(?:INSERT|NORMAL) )?`)
const DSH_CHAT_EXPAND_BUTTON = new RegExp(String.raw`\u26F6\s*$`)

// Why: dsh-tui 0.17 boxes its single-line launchpad composer (`│ ❯ draft │`) under a `╭─╮` top.
function detectDshLaunchpadDraft(context: TerminalCursorContext): TerminalComposerDraft | null {
  const cursorIndex = context.rows.length - 1
  if (
    !DSH_LAUNCHPAD_ROW.test(context.rows[cursorIndex] ?? '') ||
    !DSH_COMPOSER_TOP.test(context.rows[cursorIndex - 1] ?? '')
  ) {
    return null
  }
  // Why left of the cursor: the empty launchpad paints its placeholder, undimmed, right of it.
  const typed = context.beforeCursor.replace(DSH_LAUNCHPAD_ROW, '')
  if (!typed.trim()) {
    return null
  }
  const text = `${typed}${context.afterCursor.replace(DSH_LAUNCHPAD_RIGHT_EDGE, '')}`.trim()
  const row = context.cursorViewportRow
  return { text, promptRow: row, cursorRow: row, endRow: row, promptGlyph: '❯' }
}

const indentOf = (row: string): number => row.search(/\S|$/)

// Why: dsh-tui 0.20's chat composer is a `╭─╮`/`╰─╯` box whose first row is `⌸ ❯ draft ⛶` and
// whose further draft rows sit indented under the draft; its native cursor can be on any of them.
function detectDshChatDraft(context: TerminalCursorContext): TerminalComposerDraft | null {
  const { rows, rowsBelow } = context
  const cursorIndex = rows.length - 1
  let promptIndex = cursorIndex
  while (
    !DSH_CHAT_PROMPT.test(rows[promptIndex] ?? '') ||
    !DSH_COMPOSER_TOP.test(rows[promptIndex - 1] ?? '')
  ) {
    if (promptIndex === 0 || /^\S/.test(rows[promptIndex] ?? '')) {
      return null
    }
    promptIndex -= 1
  }
  const frameIndent = indentOf(rows[promptIndex - 1] ?? '')
  const draftIndent = DSH_CHAT_PROMPT.exec(rows[promptIndex] ?? '')?.[0].length ?? 0
  // Why the frames' indent: a draft that holds frame glyphs paints them under the draft instead.
  const bottomIndex = rowsBelow.findIndex(
    (row) => indentOf(row) === frameIndent && DSH_COMPOSER_BOTTOM.test(row)
  )
  if (bottomIndex === -1) {
    return null
  }
  const draftRows = [...rows.slice(promptIndex + 1), ...rowsBelow.slice(0, bottomIndex)]
  if (draftRows.some((row) => row.trim() && indentOf(row) < draftIndent)) {
    return null
  }
  // Why: an empty draft is one row with a blank caret cell, and the tier badge paints right of it.
  if (draftRows.length === 0 && /^\s/.test(rows[promptIndex]?.slice(draftIndent) ?? '')) {
    return null
  }
  const lines = [
    ...context.typedRows.slice(promptIndex, cursorIndex + 1),
    ...context.typedRowsBelow.slice(0, bottomIndex)
  ].map((row, index) =>
    (index === 0
      ? row.replace(DSH_CHAT_PROMPT, '').replace(DSH_CHAT_EXPAND_BUTTON, '')
      : row.slice(Math.min(draftIndent, indentOf(row)))
    ).trimEnd()
  )
  const text = lines.join('\n').trim()
  if (!text) {
    return null
  }
  const promptRow = context.cursorViewportRow - (cursorIndex - promptIndex)
  return {
    text,
    promptRow,
    cursorRow: context.cursorViewportRow,
    endRow: promptRow + lines.length - 1,
    promptGlyph: '❯'
  }
}

/** The draft in dsh-tui's boxed composer: the 0.17 launchpad or the 0.20 chat composer. */
export function detectDshComposerDraft(
  context: TerminalCursorContext | null | undefined
): TerminalComposerDraft | null {
  if (!context || context.cursorHidden || context.rows.length === 0) {
    return null
  }
  return detectDshLaunchpadDraft(context) ?? detectDshChatDraft(context)
}
