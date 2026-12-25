import type { TerminalCursorContext } from './terminal-composer-draft'

// Why: Kimi boxes its editor under a `╭…╮` rule (`├…┤` below a panel): `│ > text │`, or `!` in shell
// mode, then `│   text │` rows. It hides the native cursor but parks it at the caret, fades the whole box
// on focus-out, and paints argument hints and a predicted prompt right of a first-row caret in colours that
// need not be dim. So raw rows are read, and text right of a first-row caret is never the user's.
const TEXT_COLUMN = 4
const BOX_SIDE = '│'

const isTextRow = (row: string | undefined): boolean => row?.startsWith(BOX_SIDE) ?? false

function isBorder(row: string | undefined, corners: readonly string[]): boolean {
  const trimmed = row?.trimEnd() ?? ''
  return corners.some((pair) => trimmed.startsWith(pair[0]) && trimmed.endsWith(pair[1]))
}

function rowText(row: string): string {
  const trimmed = row.trimEnd()
  return trimmed.slice(TEXT_COLUMN, trimmed.endsWith(BOX_SIDE) ? -1 : undefined).trim()
}

/** Kimi's composer text, led by `!` in shell mode; '' when empty, null when the cursor is outside it
 *  or on the first character of its only row: a recalled prompt, or a newer Kimi's predicted one. */
export function readKimiComposerDraft(
  context: TerminalCursorContext | null | undefined
): string | null {
  if (!context) {
    return null
  }
  const { rows, rowsBelow, beforeCursor } = context
  const caret = rows.length - 1
  const top = rows.findLastIndex((row) => !isTextRow(row))
  const bottom = rowsBelow.findIndex((row) => !isTextRow(row))
  const first = rows[top + 1] ?? ''
  const shellMode = first.startsWith(`${BOX_SIDE} ! `)
  if (
    top === caret ||
    !isBorder(rows[top], ['╭╮', '├┤']) ||
    !isBorder(rowsBelow[bottom], ['╰╯']) ||
    !(shellMode || first.startsWith(`${BOX_SIDE} > `))
  ) {
    return null
  }
  const text = [
    caret === top + 1 ? beforeCursor.slice(TEXT_COLUMN) : rowText(first),
    ...rows.slice(top + 2).map(rowText),
    ...rowsBelow.slice(0, bottom).map(rowText)
  ]
    .join('\n')
    .trim()
  if (shellMode) {
    return `!${text}`
  }
  return text || first[TEXT_COLUMN] === ' ' ? text : null
}
