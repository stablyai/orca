import type { TerminalCursorContext } from './terminal-composer-draft'
import { CLAUDE_QUEUE_HINT } from './terminal-composer-stock-placeholder'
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
export function isPlaceholderStyledGlyph(cell: TerminalCursorCell): boolean {
  return !cell.isFgDefault() && !cell.isBold()
}

// Claude Code 2.1.358 uses grey instead of dim on light themes, except under its painted caret.
export function isClaudeQueueHint<Cell extends TerminalCursorCell>(
  text: string,
  line: TerminalCursorLine<Cell>,
  fromX: number,
  cursorHidden: boolean,
  reusableCell?: Cell
): boolean {
  if (text !== CLAUDE_QUEUE_HINT) {
    return false
  }
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === ' ') {
      continue
    }
    const cell = line.getCell(fromX + i, reusableCell)
    if (!cell || cell.isBold() || cell.isDim()) {
      return false
    }
    if (i === 0 && cursorHidden && cell.isInverse() && cell.isFgDefault()) {
      continue
    }
    if (cell.isInverse() || cell.getFgColor() !== 0x5f5f5f) {
      return false
    }
  }
  return true
}

function undimmedText<Cell extends TerminalCursorCell>(
  line: TerminalCursorLine<Cell>,
  clipped: ClippedTerminalLineColumns | undefined,
  fromX: number,
  trimRight: boolean,
  reusableCell?: Cell
): { text: string; placeholderStyle: boolean } {
  let text = ''
  let placeholderStyle: boolean | undefined
  const end = clipped?.textEnd ?? line.length
  for (let x = fromX; x < end; x += 1) {
    const cell = line.getCell(x, reusableCell)
    if (!cell || cell.isDim() || cell.getWidth() === 0) {
      continue
    }
    const chars = cell.getChars()
    if (chars.trim()) {
      placeholderStyle = (placeholderStyle ?? true) && isPlaceholderStyledGlyph(cell)
    }
    text += chars || ' '
  }
  if (!trimRight && clipped?.splitWideCell && fromX <= end) {
    text += ' '
  }
  return { text: trimRight ? text.trimEnd() : text, placeholderStyle: placeholderStyle === true }
}

function readUndimmedTextAndFirstVisibleStyle<Cell extends TerminalCursorCell>(
  line: TerminalCursorLine<Cell>,
  clipped: ClippedTerminalLineColumns | undefined,
  trimRight: boolean,
  style: 'bold' | 'customForeground',
  reusableCell?: Cell
): { text: string; firstVisibleStyle: boolean } {
  let text = ''
  let firstVisibleStyle = false
  let foundVisibleCell = false
  const end = clipped?.textEnd ?? line.length
  for (let x = 0; x < end; x += 1) {
    const cell = line.getCell(x, reusableCell)
    if (!cell || cell.getWidth() === 0) {
      continue
    }
    const chars = cell.getChars()
    if (!foundVisibleCell && chars.trim()) {
      firstVisibleStyle = style === 'bold' ? Boolean(cell.isBold()) : !cell.isFgDefault()
      foundVisibleCell = true
    }
    if (!cell.isDim()) {
      text += chars || ' '
    }
  }
  if (!trimRight && clipped?.splitWideCell) {
    text += ' '
  }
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
      ? readUndimmedTextAndFirstVisibleStyle(line, clipped, trimRight, 'bold', reusableCell)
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
          clipped,
          trimRight,
          'customForeground',
          reusableCell
        )
      : undefined
    typedRowsBelow.push(scan?.text ?? '')
    rowsBelowWrapped.push(line?.isWrapped ?? false)
    rowsBelowCustomForeground.push(scan?.firstVisibleStyle ?? false)
    rowsBelowFilled.push(line?.getCell(0, reusableCell)?.isBgDefault() === false)
  }
  const trimAfterCursor = !(buffer.getLine(cursorRow + 1)?.isWrapped ?? false)
  const afterCursor = undimmedText(
    cursorLine,
    cursorColumns,
    buffer.cursorX,
    trimAfterCursor,
    reusableCell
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
    claudeQueueHint: isClaudeQueueHint(
      afterCursor.text,
      cursorLine,
      buffer.cursorX,
      cursorHidden,
      reusableCell
    ),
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
