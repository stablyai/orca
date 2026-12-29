import type { TerminalCursorContext } from './terminal-composer-draft'
import type { TerminalGridReadOptions } from '../viewport/terminal-line-applied-columns'
import {
  isClaudeQueueHint,
  isPlaceholderStyledGlyph,
  readTerminalGridCursorLineContext
} from './terminal-grid-cursor-line-context'

export type TerminalCursorCell = {
  getChars(): string
  getFgColor(): number
  getWidth(): number
  isBold(): boolean | number
  isDim(): boolean | number
  isFgDefault(): boolean | number
  isBgDefault(): boolean | number
  isInverse(): boolean | number
}

export type TerminalCursorLine<Cell extends TerminalCursorCell> = {
  readonly isWrapped: boolean
  readonly length: number
  getCell(column: number, reusableCell?: Cell): Cell | undefined
  translateToString(trimRight?: boolean, startColumn?: number, endColumn?: number): string
}

export type TerminalCursorContextSource<Cell extends TerminalCursorCell = TerminalCursorCell> = {
  readonly cols: number
  readonly rows: number
  readonly modes: { readonly showCursor: boolean }
  readonly buffer: {
    readonly active: {
      readonly type?: 'normal' | 'alternate'
      readonly baseY: number
      readonly cursorX: number
      readonly cursorY: number
      readonly viewportY: number
      getLine(row: number): TerminalCursorLine<Cell> | undefined
      getNullCell?(): Cell
    }
  }
}

function undimmedText<Cell extends TerminalCursorCell>(
  line: TerminalCursorLine<Cell>,
  fromX = 0,
  trimRight = true,
  reusableCell?: Cell
): { text: string; placeholderStyle: boolean } {
  let text = ''
  let placeholderStyle: boolean | undefined
  for (let x = fromX; x < line.length; x += 1) {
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
  return { text: trimRight ? text.trimEnd() : text, placeholderStyle: placeholderStyle === true }
}

function readUndimmedTextAndFirstVisibleStyle<Cell extends TerminalCursorCell>(
  line: TerminalCursorLine<Cell>,
  trimRight: boolean,
  style: 'bold' | 'customForeground',
  reusableCell?: Cell
): { text: string; firstVisibleStyle: boolean } {
  let text = ''
  let firstVisibleStyle = false
  let foundVisibleCell = false
  for (let x = 0; x < line.length; x += 1) {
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
  return { text: trimRight ? text.trimEnd() : text, firstVisibleStyle }
}

export function readTerminalCursorLineContext<Cell extends TerminalCursorCell>(
  terminal: TerminalCursorContextSource<Cell>,
  rowsAroundCursor: number,
  options?: TerminalGridReadOptions
): TerminalCursorContext | null {
  // Keep live screen and IME reads free of per-row clipping checks.
  if (options?.clipToGrid) {
    return readTerminalGridCursorLineContext(terminal, rowsAroundCursor)
  }
  const buffer = terminal.buffer.active
  const cursorRow = buffer.baseY + buffer.cursorY
  const cursorLine = buffer.getLine(cursorRow)
  if (!cursorLine) {
    return null
  }
  const reusableCell = buffer.getNullCell?.()
  const cursorHidden = !terminal.modes.showCursor
  // Why: a hidden native cursor needs screen evidence, read from the cursor cell alone and only then.
  const hiddenCursorEvidence = cursorHidden
    ? {
        activeBuffer: buffer.type,
        cursorInverse: Boolean(cursorLine.getCell(buffer.cursorX, reusableCell)?.isInverse())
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
    const nextLineIsWrapped = buffer.getLine(row + 1)?.isWrapped ?? false
    rows.push(line?.translateToString(!nextLineIsWrapped) ?? '')
    const scan = line
      ? readUndimmedTextAndFirstVisibleStyle(line, !nextLineIsWrapped, 'bold', reusableCell)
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
    const nextLineIsWrapped = buffer.getLine(row + 1)?.isWrapped ?? false
    rowsBelow.push(line?.translateToString(!nextLineIsWrapped) ?? '')
    const scan = line
      ? readUndimmedTextAndFirstVisibleStyle(
          line,
          !nextLineIsWrapped,
          'customForeground',
          reusableCell
        )
      : undefined
    typedRowsBelow.push(scan?.text ?? '')
    rowsBelowWrapped.push(line?.isWrapped ?? false)
    rowsBelowCustomForeground.push(scan?.firstVisibleStyle ?? false)
    rowsBelowFilled.push(line?.getCell(0, reusableCell)?.isBgDefault() === false)
  }
  const afterCursor = undimmedText(
    cursorLine,
    buffer.cursorX,
    !(buffer.getLine(cursorRow + 1)?.isWrapped ?? false),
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
    beforeCursor: cursorLine.translateToString(true, 0, buffer.cursorX),
    afterCursor: afterCursor.text,
    afterCursorPlaceholderStyle: afterCursor.placeholderStyle,
    claudeQueueHint: isClaudeQueueHint(
      afterCursor.text,
      cursorLine,
      buffer.cursorX,
      cursorHidden,
      reusableCell
    ),
    rawAfterCursor: cursorLine.translateToString(
      !(buffer.getLine(cursorRow + 1)?.isWrapped ?? false),
      buffer.cursorX
    ),
    cursorHidden,
    cursorViewportRow: cursorRow - buffer.viewportY,
    ...hiddenCursorEvidence
  }
}
