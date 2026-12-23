import { rangeForParsedFileLink, type WrappedLogicalLine } from './wrapped-terminal-link-ranges'
import type { TerminalLinkBufferRange } from './terminal-link-buffer'

export function rangeForParsedLinkOnRow(
  logicalLine: WrappedLogicalLine,
  startIndex: number,
  endIndex: number,
  bufferLineNumber: number
): TerminalLinkBufferRange | null {
  const row = logicalLine.rows.find((row) => row.y + 1 === bufferLineNumber)
  if (!row) {
    return null
  }
  const start = Math.max(startIndex, row.startIndex)
  const end = Math.min(endIndex, row.startIndex + row.text.length)
  if (start >= end) {
    return null
  }
  return rangeForParsedFileLink({ ...logicalLine, rows: [row] }, start, end)
}

/** A parsed link's cells: only those on this row when the line's links are drawn row by row. */
export function rangeForParsedLinkFromRow(
  logicalLine: WrappedLogicalLine,
  parsed: { startIndex: number; endIndex: number },
  bufferLineNumber: number
): TerminalLinkBufferRange | null {
  return logicalLine.rowScopedLinks
    ? rangeForParsedLinkOnRow(logicalLine, parsed.startIndex, parsed.endIndex, bufferLineNumber)
    : rangeForParsedFileLink(logicalLine, parsed.startIndex, parsed.endIndex)
}
