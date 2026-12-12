import type { TerminalCursorContext } from './terminal-composer-draft'

// Why: OMP draws its composer in a `composer.shape`, both of these with text from column 3. The
// default `band` puts `╰─ ` before the first row and blanks before the rest; the classic `box` hangs
// `│  …  │` rows under a `╭…╮` status border and merges its last row into the `╰─ … ─╯` bottom border.
// OMP paints its hint and its ghost text (a predicted next prompt, a word completion) undimmed right of
// the caret once the caret ends its line, so text right of the caret is never read as the user's.
const TEXT_COLUMN = 3
const FIRST_ROW_GUTTER = '╰─ '
const BAND_INDENT = '   '
const BOX_TOP = '╭'
const BOX_SIDE = '│'
const BOX_BOTTOM = '╰'
const BOX_RULE = '─'
const BOX_END = '╯'
// The trailing space keeps the bare bottom border (`╰───╯`) from reading as the box's last text row.
const BOX_LAST_ROW_LEAD = `${BOX_BOTTOM}${BOX_RULE} `
// OMP leads the editor's first row with a queued compaction's chip: `compactionLabel` (glyph, absent
// in the ascii preset; method; cold marker), the target budget, then a space.
const PENDING_COMPACTION_CHIP =
  /^(?:[^\s\p{ASCII}]+ )?(?:Server compaction|Snapcompact|Handoff|Soft compaction|Spotlight|Shake|Smolscan|Compaction)(?: \[cold\]| [^\s\p{ASCII}]+)?(?: <\d+(?:\.\d)?[kmb]?)?(?: |$)/u

function isBoxSideRow(row: string | undefined): boolean {
  return row?.startsWith(BOX_SIDE) ?? false
}

function isBoxLastRow(row: string | undefined): boolean {
  return row !== undefined && row.startsWith(BOX_LAST_ROW_LEAD) && row.trimEnd().endsWith(BOX_END)
}

/** The bottom border alone, drawn on its own row when OMP keeps the box's last text row open for an IME. */
function isBoxBottomRule(row: string | undefined): boolean {
  const trimmed = row?.trimEnd() ?? ''
  return (
    trimmed.length > 2 &&
    trimmed.startsWith(BOX_BOTTOM) &&
    trimmed.endsWith(BOX_END) &&
    !trimmed.slice(1, -1).replaceAll(BOX_RULE, '')
  )
}

function isBandContinuationRow(row: string | undefined): boolean {
  return row !== undefined && (row === '' || row.startsWith(BAND_INDENT))
}

function boxRowText(row: string): string {
  let text = row.slice(TEXT_COLUMN).trimEnd()
  if (text.endsWith(BOX_END)) {
    text = text.slice(0, -1)
    text = text.endsWith(BOX_RULE) ? text.slice(0, -1) : text
  } else if (text.endsWith(BOX_SIDE)) {
    text = text.slice(0, -1)
  }
  return text.trim()
}

/** The composer's rows around the cursor's: box rows carry their right border, band rows none. */
function ompComposerRows(
  context: TerminalCursorContext
): { above: string[]; below: string[]; rowText: (row: string) => string } | null {
  const { rows, rowsBelow } = context
  const cursorIndex = rows.length - 1
  const cursorRow = rows[cursorIndex] ?? ''
  if (isBoxSideRow(cursorRow) || isBoxLastRow(cursorRow)) {
    let top = cursorIndex
    while (isBoxSideRow(rows[top - 1])) {
      top -= 1
    }
    if (!rows[top - 1]?.startsWith(BOX_TOP)) {
      return null
    }
    let end = 0
    if (!isBoxLastRow(cursorRow)) {
      while (isBoxSideRow(rowsBelow[end])) {
        end += 1
      }
      if (isBoxLastRow(rowsBelow[end])) {
        end += 1
      } else if (!isBoxBottomRule(rowsBelow[end])) {
        return null
      }
    }
    return {
      above: rows.slice(top, cursorIndex),
      below: rowsBelow.slice(0, end),
      rowText: boxRowText
    }
  }
  let top = cursorIndex
  while (top >= 0 && !rows[top]?.startsWith(FIRST_ROW_GUTTER)) {
    if (!isBandContinuationRow(rows[top])) {
      return null
    }
    top -= 1
  }
  if (top === -1) {
    return null
  }
  let end = 0
  while (isBandContinuationRow(rowsBelow[end])) {
    end += 1
  }
  return {
    above: rows.slice(top, cursorIndex),
    below: rowsBelow.slice(0, end),
    rowText: (row) => row.slice(TEXT_COLUMN).trim()
  }
}

function withoutPendingCompactionChip(row: string): string {
  const chip = PENDING_COMPACTION_CHIP.exec(row.slice(TEXT_COLUMN))
  return chip ? row.slice(0, TEXT_COLUMN) + row.slice(TEXT_COLUMN + chip[0].length) : row
}

/** OMP's composer text: its rows up to the caret and below it, '' when empty, null when the cursor is
 *  outside a `band` or `box` composer. A draft whose caret sits at its very start reads as empty. */
export function readOmpComposerDraft(
  context: TerminalCursorContext | null | undefined
): string | null {
  // Why: a hidden cursor is not on the caret: OMP hides it under a selector, and with
  // `showHardwareCursor: false` parks it at column 0 of its last row.
  if (!context || context.cursorHidden) {
    return null
  }
  const composer = ompComposerRows(context)
  if (!composer) {
    return null
  }
  const throughCaret = [...composer.above, context.beforeCursor]
  throughCaret[0] = withoutPendingCompactionChip(throughCaret[0])
  const caretIndex = throughCaret.length - 1
  return [
    ...throughCaret.map((row, index) =>
      index === caretIndex ? row.slice(TEXT_COLUMN).trim() : composer.rowText(row)
    ),
    ...composer.below.map(composer.rowText)
  ]
    .join('\n')
    .trim()
}
