import { COMPOSER_FRAME_LINE, type TerminalCursorContext } from './terminal-composer-draft'

type ProjectedComposer = { lines: readonly string[]; draft?: string }

// OMP paints the empty editor's shortcuts in a theme colour, not SGR dim.
const SHORTCUT_HINT =
  /^(?:(?:\u21E7\u21E5|Shift\+Tab|\u{F0636} \u{F0312}) to change thinking effort|(?:\u2190 ?\u2190|Left Left) to see \d+ running agents?)$/u

function isGutter(row: string): boolean {
  return row.startsWith('╰─') || row.startsWith('❯') || row.startsWith('▐') || row.startsWith('▎')
}

/** OMP 19.5: read the entire editor, including rows below the caret. Null means no recognised editor. */
export function readOmpComposerDraft(
  screen: TerminalCursorContext | ProjectedComposer
): string | null {
  if ('draft' in screen && screen.draft) {
    return SHORTCUT_HINT.test(screen.draft) ? '' : screen.draft
  }
  const context = 'rows' in screen ? screen : undefined
  const rows = 'lines' in screen ? screen.lines : [...screen.rows, ...screen.rowsBelow]
  let start = rows.findLastIndex(isGutter)
  let end = start
  const gutter = rows[start]?.[0]
  const prefix = gutter === '╰' ? 3 : gutter ? 2 : 1
  let body: string[]

  // The band starts at ╰─, but in box mode the same gutter ends the editor.
  if (
    gutter === '╰' &&
    rows[end].endsWith('╯') &&
    (rows[start - 1]?.startsWith('╭') || rows[start - 1]?.startsWith('│'))
  ) {
    while (rows[start - 1]?.startsWith('│')) {
      start--
    }
    if (rows[end].startsWith('╰──')) {
      end--
    }
    body = rows.slice(start, end + 1).map((row) => {
      if (row.startsWith('│')) {
        return row.slice(prefix, row.endsWith('│') ? -1 : undefined)
      }
      return row.slice(prefix, row.endsWith('─╯') ? -2 : -1)
    })
  } else if (gutter === '▐' || gutter === '▎') {
    while (rows[start - 1]?.startsWith(gutter)) {
      start--
    }
    body = rows
      .slice(start, end + 1)
      .map((row) => row.slice(prefix, gutter === '▐' && row.endsWith('▌') ? -1 : undefined))
  } else if (gutter === '╰' || gutter === '❯') {
    const indent = ' '.repeat(prefix)
    while (end + 1 < rows.length && (!rows[end + 1].trim() || rows[end + 1].startsWith(indent))) {
      end++
    }
    body = rows.slice(start, end + 1).map((row) => row.slice(prefix))
  } else {
    // The Pi layout has only a pair of horizontal rules and one cell of padding.
    const bottom = rows.findLastIndex((row) => COMPOSER_FRAME_LINE.test(row))
    const top = rows.findLastIndex((row, index) => index < bottom && COMPOSER_FRAME_LINE.test(row))
    if (top === -1) {
      return null
    }
    start = top + 1
    end = bottom - 1
    body = rows.slice(start, bottom).map((row) => row.slice(prefix))
  }
  if (context && (context.rows.length - 1 < start || context.rows.length - 1 > end)) {
    return null
  }
  const text = body
    .map((row) => row.trimEnd())
    .join('\n')
    .trimEnd()
  const caretAtStart =
    !context || (context.rows.length - 1 === start && context.beforeCursor.length <= prefix)
  return caretAtStart && text.startsWith(' ') && SHORTCUT_HINT.test(text.trimStart())
    ? ''
    : text.trim()
}
