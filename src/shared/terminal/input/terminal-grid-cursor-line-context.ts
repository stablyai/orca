import type { TerminalCursorContext } from './terminal-composer-draft'
import {
  getClippedTerminalLineColumns,
  translateClippedTerminalLine,
  type ClippedTerminalLineColumns
} from '../viewport/terminal-line-applied-columns'

import type {
  TerminalCursorCell,
  TerminalCursorContextSource,
  TerminalCursorLine
} from './terminal-cursor-line-context'

/** Undimmed placeholders keep a set, non-bold foreground; typed text keeps the default one. */
function isPlaceholderStyledGlyph(cell: TerminalCursorCell): boolean {
  return !cell.isFgDefault() && !cell.isBold()
}

function isClaudeHintGlyph(cell: TerminalCursorCell): boolean {
  return (
    !cell.isBold() &&
    !cell.isInverse() &&
    ((cell.isFgRGB() && cell.getFgColor() === 0x5f5f5f) ||
      (cell.isFgPalette() && cell.getFgColor() === 240))
  )
}

// Wrapped rows keep their padding. Vendored xterm counts cells here, including wide glyphs.
function cursorTextScanEnd<Cell extends TerminalCursorCell>(
  line: TerminalCursorLine<Cell>,
  trimRight: boolean
): number {
  return trimRight && line.getTrimmedLength
    ? Math.min(line.length, line.getTrimmedLength())
    : line.length
}

export function readTextAfterCursor<Cell extends TerminalCursorCell>(
  line: TerminalCursorLine<Cell>,
  fromX: number,
  trimRight: boolean,
  cursorHidden: boolean,
  reusableCell?: Cell,
  clipped?: ClippedTerminalLineColumns
): { text: string; placeholderStyle: boolean; claudeHintStyle: boolean; plain: boolean } {
  let text = ''
  let placeholderStyle: boolean | undefined
  let claudeHintStyle = false
  let hasGlyphAfterCaret = false
  let plain = true
  const end = clipped?.textEnd ?? cursorTextScanEnd(line, trimRight)
  for (let x = fromX; x < end; x += 1) {
    const cell = line.getCell(x, reusableCell)
    if (!cell || cell.isDim() || cell.getWidth() === 0) {
      continue
    }
    const chars = cell.getChars()
    if (chars.trim()) {
      placeholderStyle = (placeholderStyle ?? true) && isPlaceholderStyledGlyph(cell)
      const caret = x === fromX && cursorHidden && Boolean(cell.isInverse())
      plain = plain && Boolean(cell.isFgDefault()) && !cell.isBold() && (caret || !cell.isInverse())
      if (x === fromX) {
        // Claude's painted caret inverts the first glyph and resets its foreground.
        claudeHintStyle = (caret && plain) || isClaudeHintGlyph(cell)
      } else if (claudeHintStyle) {
        hasGlyphAfterCaret = true
        claudeHintStyle = isClaudeHintGlyph(cell)
      }
    }
    text += chars || ' '
  }
  if (!trimRight && clipped?.splitWideCell && fromX <= end) {
    text += ' '
  }
  return {
    text: trimRight ? text.trimEnd() : text,
    placeholderStyle: placeholderStyle === true,
    claudeHintStyle: claudeHintStyle && hasGlyphAfterCaret,
    plain
  }
}

function scanUndimmedText<Cell extends TerminalCursorCell>(
  line: TerminalCursorLine<Cell>,
  end: number,
  reusableCell?: Cell
): { text: string; firstVisibleColumn: number } {
  if (line.getUndimmedText) {
    return line.getUndimmedText(end)
  }
  let text = ''
  let firstVisibleColumn = -1
  for (let x = 0; x < end; x += 1) {
    const cell = line.getCell(x, reusableCell)
    if (!cell || cell.getWidth() === 0) {
      continue
    }
    const chars = cell.getChars() || ' '
    if (firstVisibleColumn === -1 && chars !== ' ' && chars.trim()) {
      firstVisibleColumn = x
    }
    if (!cell.isDim()) {
      text += chars
    }
  }
  return { text, firstVisibleColumn }
}

export function readUndimmedTextAndFirstVisibleStyle<Cell extends TerminalCursorCell>(
  line: TerminalCursorLine<Cell>,
  trimRight: boolean,
  style: 'bold' | 'customForeground',
  reusableCell?: Cell,
  clipped?: ClippedTerminalLineColumns
): { text: string; firstVisibleStyle: boolean } {
  const end = clipped?.textEnd ?? cursorTextScanEnd(line, trimRight)
  const scan = scanUndimmedText(line, end, reusableCell)
  const first =
    scan.firstVisibleColumn === -1 ? undefined : line.getCell(scan.firstVisibleColumn, reusableCell)
  const firstVisibleStyle =
    first !== undefined && (style === 'bold' ? Boolean(first.isBold()) : !first.isFgDefault())
  const text = !trimRight && clipped?.splitWideCell ? `${scan.text} ` : scan.text
  return { text: trimRight ? text.trimEnd() : text, firstVisibleStyle }
}

export function readTerminalGridCursorLineContext<Cell extends TerminalCursorCell>(
  terminal: TerminalCursorContextSource<Cell>,
  rowsAroundCursor: number
): TerminalCursorContext | null {
  const buffer = terminal.buffer.active
  const cursorRow = buffer.baseY + buffer.cursorY
  const cursorLine = buffer.getLine(cursorRow)
  if (!cursorLine) {
    return null
  }
  const reusableCell = buffer.getNullCell?.()
  const cols = terminal.cols
  const cursorColumns = getClippedTerminalLineColumns(cursorLine, cols, reusableCell)
  const cursorHidden = !terminal.modes.showCursor
  // Why: a hidden native cursor needs screen evidence, read from the cursor cell alone and only then.
  const hiddenCursorEvidence = cursorHidden
    ? {
        activeBuffer: buffer.type,
        cursorInverse:
          buffer.cursorX < (cursorColumns?.textEnd ?? cursorLine.length) &&
          Boolean(cursorLine.getCell(buffer.cursorX, reusableCell)?.isInverse())
      }
    : {}
  const rows: string[] = []
  const typedRows: string[] = []
  const promptGlyphBoldRows: boolean[] = []
  const rowsWrapped: boolean[] = []
  const rowRadius = Math.max(0, Math.floor(rowsAroundCursor))
  // The cursor lives on the live screen; bound by it, not the viewport, so scrollback doesn't cut the input.
  const start = Math.max(buffer.baseY, cursorRow - rowRadius)
  for (let row = start; row <= cursorRow; row += 1) {
    const line = buffer.getLine(row)
    const trimRight = !(buffer.getLine(row + 1)?.isWrapped ?? false)
    const clipped =
      row === cursorRow
        ? cursorColumns
        : line && getClippedTerminalLineColumns(line, cols, reusableCell)
    rows.push(
      line && clipped
        ? translateClippedTerminalLine(line, clipped, trimRight, reusableCell)
        : (line?.translateToString(trimRight) ?? '')
    )
    const scan = line
      ? readUndimmedTextAndFirstVisibleStyle(line, trimRight, 'bold', reusableCell, clipped)
      : undefined
    typedRows.push(scan?.text ?? '')
    promptGlyphBoldRows.push(scan?.firstVisibleStyle ?? false)
    rowsWrapped.push(line?.isWrapped ?? false)
  }
  const rowsBelow: string[] = []
  const typedRowsBelow: string[] = []
  const rowsBelowWrapped: boolean[] = []
  const rowsBelowCustomForeground: boolean[] = []
  const rowsBelowFilled: boolean[] = []
  const end = Math.min(buffer.baseY + terminal.rows - 1, cursorRow + rowRadius)
  for (let row = cursorRow + 1; row <= end; row += 1) {
    const line = buffer.getLine(row)
    const trimRight = !(buffer.getLine(row + 1)?.isWrapped ?? false)
    const clipped = line && getClippedTerminalLineColumns(line, cols, reusableCell)
    rowsBelow.push(
      line && clipped
        ? translateClippedTerminalLine(line, clipped, trimRight, reusableCell)
        : (line?.translateToString(trimRight) ?? '')
    )
    const scan = line
      ? readUndimmedTextAndFirstVisibleStyle(
          line,
          trimRight,
          'customForeground',
          reusableCell,
          clipped
        )
      : undefined
    typedRowsBelow.push(scan?.text ?? '')
    rowsBelowWrapped.push(line?.isWrapped ?? false)
    rowsBelowCustomForeground.push(scan?.firstVisibleStyle ?? false)
    rowsBelowFilled.push(line?.getCell(0, reusableCell)?.isBgDefault() === false)
  }
  const trimAfterCursor = !(buffer.getLine(cursorRow + 1)?.isWrapped ?? false)
  const afterCursor = readTextAfterCursor(
    cursorLine,
    buffer.cursorX,
    trimAfterCursor,
    cursorHidden,
    reusableCell,
    cursorColumns
  )
  return {
    rows,
    typedRows,
    promptGlyphBoldRows,
    rowsWrapped,
    rowsBelow,
    typedRowsBelow,
    rowsBelowWrapped,
    rowsBelowCustomForeground,
    rowsBelowFilled,
    cursorRowFilled: cursorLine.getCell(0, reusableCell)?.isBgDefault() === false,
    beforeCursor: cursorColumns
      ? translateClippedTerminalLine(
          cursorLine,
          cursorColumns,
          true,
          reusableCell,
          0,
          buffer.cursorX
        )
      : cursorLine.translateToString(true, 0, buffer.cursorX),
    afterCursor: afterCursor.text,
    afterCursorPlaceholderStyle: afterCursor.placeholderStyle,
    claudeHintStyle: afterCursor.claudeHintStyle,
    afterCursorPlain: afterCursor.plain,
    rawAfterCursor: cursorColumns
      ? translateClippedTerminalLine(
          cursorLine,
          cursorColumns,
          trimAfterCursor,
          reusableCell,
          buffer.cursorX
        )
      : cursorLine.translateToString(trimAfterCursor, buffer.cursorX),
    cursorHidden,
    cursorViewportRow: cursorRow - buffer.viewportY,
    ...hiddenCursorEvidence
  }
}
