import { buildEdgeWrappedHttpLogicalLineCandidates } from './edge-wrapped-terminal-http-links'
import { buildHardWrappedHttpLogicalLineCandidates } from './hard-wrapped-terminal-http-links'
import { dedupeLogicalLines } from './terminal-link-logical-line-deduplication'
import { buildWrappedLogicalLine, type WrappedLogicalLine } from './wrapped-terminal-link-ranges'
import type { TerminalLinkBuffer } from './terminal-link-buffer'

export function hasHardWrappedRows(logicalLine: WrappedLogicalLine): boolean {
  return logicalLine.rows.slice(1).some((row) => !row.isWrapped)
}

function trimWideGlyphWrapPadding(
  buffer: TerminalLinkBuffer,
  logicalLine: WrappedLogicalLine | null
): WrappedLogicalLine | null {
  if (!logicalLine || logicalLine.rows.length < 2) {
    return logicalLine
  }
  let changed = false
  let text = ''
  const rows = logicalLine.rows.map((row, index) => {
    const nextRow = logicalLine.rows[index + 1]
    // A wide glyph moved to the next row leaves an empty cell; an erased cell looks the same but is a real gap.
    const trimPadding =
      nextRow !== undefined &&
      row.text.endsWith(' ') &&
      row.columns.length === row.text.length + 1 &&
      buffer.getLine(nextRow.y)?.getCell?.(0)?.getWidth?.() === 2 &&
      buffer
        .getLine(row.y)
        ?.getCell?.(row.lineLength - 1)
        ?.getChars?.() === ''
    const rowText = trimPadding ? row.text.slice(0, -1) : row.text
    if (trimPadding) {
      changed = true
    }
    const adjustedRow = {
      ...row,
      text: rowText,
      columns: trimPadding ? row.columns.slice(0, -1) : row.columns,
      startIndex: text.length
    }
    text += rowText
    return adjustedRow
  })
  return changed ? { ...logicalLine, text, rows } : logicalLine
}

export function buildTerminalHttpLogicalLines(
  buffer: TerminalLinkBuffer,
  bufferLineNumber: number
) {
  const nativeWrappedLogicalLine = trimWideGlyphWrapPadding(
    buffer,
    buildWrappedLogicalLine(buffer, bufferLineNumber)
  )
  return dedupeLogicalLines([
    ...(nativeWrappedLogicalLine && nativeWrappedLogicalLine.rows.length > 1
      ? [nativeWrappedLogicalLine]
      : []),
    ...buildHardWrappedHttpLogicalLineCandidates(buffer, bufferLineNumber),
    ...buildEdgeWrappedHttpLogicalLineCandidates(buffer, bufferLineNumber),
    ...(nativeWrappedLogicalLine && nativeWrappedLogicalLine.rows.length === 1
      ? [nativeWrappedLogicalLine]
      : [])
  ]).sort((left, right) => Number(hasHardWrappedRows(right)) - Number(hasHardWrappedRows(left)))
}
