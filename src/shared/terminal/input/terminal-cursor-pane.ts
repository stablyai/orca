import type { TerminalPaneColumns } from './terminal-composer-draft'
import type {
  TerminalCursorCell,
  TerminalCursorContextSource,
  TerminalCursorLine
} from './terminal-cursor-line-context'

const PANE_RULE = '\u2502'

function isBlank(cell: TerminalCursorCell | undefined): boolean {
  return !cell?.getChars().trim()
}

function paneLine<Cell extends TerminalCursorCell>(
  line: TerminalCursorLine<Cell>,
  start: number,
  length: number,
  nullCell: Cell | undefined
): TerminalCursorLine<Cell> {
  const readTrimmedLength = (): number => {
    let end = length
    while (end > 0 && isBlank(line.getCell(start + end - 1, nullCell))) {
      end -= 1
    }
    return end
  }
  let trimmedLength: number | undefined
  const getTrimmedLength = (): number => (trimmedLength ??= readTrimmedLength())
  return {
    isWrapped: false,
    length,
    getTrimmedLength,
    getCell: (column, reusableCell) =>
      column < length ? line.getCell(start + column, reusableCell) : undefined,
    translateToString: (trimRight, from = 0, to = length) => {
      const end = Math.min(to, trimRight ? getTrimmedLength() : length)
      return end > from ? line.translateToString(false, start + from, start + end) : ''
    }
  }
}

/** The pane that holds the cursor of a full-screen program that splits its screen with full-height rules,
 *  read as a screen of its own; null when it splits none. */
export function readCursorPane<Cell extends TerminalCursorCell>(
  terminal: TerminalCursorContextSource<Cell>
): (TerminalCursorContextSource<Cell> & { columns: TerminalPaneColumns }) | null {
  const buffer = terminal.buffer.active
  const lineAt = (row: number) => buffer.getLine(buffer.baseY + row)
  if (buffer.type !== 'alternate' || !lineAt(0)?.translateToString(true).includes(PANE_RULE)) {
    return null
  }
  const nullCell = buffer.getNullCell?.()
  const cellAt = (row: number, column: number) => lineAt(row)?.getCell(column, nullCell)
  const isRuleAt = (row: number, column: number): boolean =>
    cellAt(row, column)?.getChars() === PANE_RULE
  const rows = Array.from({ length: terminal.rows }, (_, row) => row)
  const isRule = (column: number): boolean =>
    isRuleAt(0, column) &&
    isRuleAt(terminal.rows - 1, column) &&
    // A popup centered over both panes covers the middle of the rule.
    rows.filter((row) => isRuleAt(row, column)).length * 2 >= terminal.rows

  let start = 0
  let end = terminal.cols
  for (let column = 0; column < terminal.cols; column += 1) {
    if (!isRule(column)) {
      continue
    }
    if (column >= buffer.cursorX) {
      end = column
      break
    }
    start = column + 1
  }
  if (start === 0 && end === terminal.cols) {
    return null
  }
  // A column left blank beside the rule is its margin, and prompts are told by their first column.
  if (start > 0 && start < buffer.cursorX && rows.every((row) => isBlank(cellAt(row, start)))) {
    start += 1
  }
  return {
    columns: { start, end },
    cols: end - start,
    rows: terminal.rows,
    modes: terminal.modes,
    buffer: {
      active: {
        type: buffer.type,
        baseY: buffer.baseY,
        cursorX: buffer.cursorX - start,
        cursorY: buffer.cursorY,
        viewportY: buffer.viewportY,
        ...(nullCell && { getNullCell: () => nullCell }),
        getLine: (row) => {
          const line = buffer.getLine(row)
          return line && paneLine(line, start, end - start, nullCell)
        }
      }
    }
  }
}
