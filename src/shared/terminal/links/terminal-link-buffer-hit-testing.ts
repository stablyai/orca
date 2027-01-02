import { buildTerminalHttpLogicalLines, hasHardWrappedRows } from './terminal-http-logical-lines'
import { extractTerminalHttpLinks } from './terminal-http-url-extraction'
import { NAMED_RELATIVE_FOLDER_PATTERN } from './terminal-file-link-detection-ranges'
import { isTrailingProseFileUriGuess } from './terminal-file-uri-link'
import { readLineStartLocation } from './terminal-spaced-path-candidates'
import { dedupeLogicalLines } from './terminal-link-logical-line-deduplication'
import { rangeForParsedLinkOnRow } from './terminal-link-row-range'
import {
  extractTerminalFileLinkReadings,
  type ParsedTerminalFileLink,
  type TerminalFileLinkReadings
} from './terminal-links'
import { terminalLogicalLinkHasOscLink, terminalRangeHasOscLink } from './terminal-osc-link-cells'
import {
  buildHardWrappedPathLogicalLineCandidates,
  buildWrappedLogicalLine,
  rangeForParsedFileLink,
  toWrappedLogicalLine,
  type WrappedLogicalLine
} from './wrapped-terminal-link-ranges'
import type { TerminalLinkBuffer, TerminalLinkBufferRange } from './terminal-link-buffer'

// Claude Code splits a command's output lines this many columns before the right edge.
const HARD_WRAP_RIGHT_MARGIN = 5
// A table count (`2  src/a.ts`) or a code frame's line number (`6|`) starts a row of its own.
const NUMBERED_ROW_PATTERN = /^\s*\d+(?:\s{2,}\S|\s*[|│])/
// The digits of a timestamp in a file name (`2026-12-28T10:30:45.json`) are no line number.
const LINE_NUMBER_AT_END_PATTERN = /(?<!\d{4}-\d\d-\d\d[Tt_]\d\d(?::\d\d)?):\d+$/

/** 1-based buffer cell, matching xterm link ranges. */
export type TerminalLinkBufferPosition = { x: number; y: number }

type TerminalFileLinkAtBufferPosition = ParsedTerminalFileLink & {
  logicalLine: WrappedLogicalLine
}

export function findTerminalHttpLinkAtBufferPosition(
  buffer: TerminalLinkBuffer,
  position: TerminalLinkBufferPosition,
  terminalColumns: number
): string | null {
  return findHttpLinkInLogicalLines(
    buffer,
    buildTerminalHttpLogicalLines(buffer, position.y),
    position,
    terminalColumns
  )
}

/** Only rows xterm itself wrapped, so a guessed hard-wrap or edge join cannot claim the cell. */
export function findSoftWrappedTerminalHttpLinkAtBufferPosition(
  buffer: TerminalLinkBuffer,
  position: TerminalLinkBufferPosition,
  terminalColumns: number
): string | null {
  const logicalLine = buildWrappedLogicalLine(buffer, position.y)
  return logicalLine
    ? findHttpLinkInLogicalLines(buffer, [logicalLine], position, terminalColumns)
    : null
}

function findHttpLinkInLogicalLines(
  buffer: TerminalLinkBuffer,
  logicalLines: WrappedLogicalLine[],
  position: TerminalLinkBufferPosition,
  terminalColumns: number
): string | null {
  for (const logicalLine of logicalLines) {
    for (const parsed of extractTerminalHttpLinks(logicalLine.text)) {
      const range = rangeForParsedFileLink(logicalLine, parsed.startIndex, parsed.endIndex)
      const rowRange = rangeForParsedLinkOnRow(
        logicalLine,
        parsed.startIndex,
        parsed.endIndex,
        position.y
      )
      if (
        !range ||
        (hasHardWrappedRows(logicalLine) && range.start.y === range.end.y) ||
        !rowRange ||
        !rangeContainsBufferPosition(rowRange, position, terminalColumns) ||
        terminalLogicalLinkHasOscLink(buffer, logicalLine, parsed.startIndex, parsed.endIndex)
      ) {
        continue
      }
      return parsed.url
    }
  }
  return null
}

// Why: a wrongly joined path is dropped as missing, but nothing checks a joined line number.
function withoutNextRowNumber(candidate: WrappedLogicalLine): WrappedLogicalLine {
  const { text, rows } = candidate
  const cut = rows.findIndex((row, index) => {
    if (index === 0 || row.isWrapped || !/^\d/.test(row.text)) {
      return false
    }
    const previous = rows[index - 1]
    const freeColumns = previous.lineLength - previous.columns[previous.text.length]
    return (
      (freeColumns > HARD_WRAP_RIGHT_MARGIN || NUMBERED_ROW_PATTERN.test(row.sourceText)) &&
      LINE_NUMBER_AT_END_PATTERN.test(text.slice(0, row.startIndex))
    )
  })
  return cut === -1
    ? candidate
    : toWrappedLogicalLine(rows.slice(0, cut), text.slice(0, rows[cut].startIndex))
}

export function buildCandidateLogicalLinesForBufferPosition(
  buffer: TerminalLinkBuffer,
  bufferLineNumber: number
): WrappedLogicalLine[] {
  const hardWrappedCandidates = buildHardWrappedPathLogicalLineCandidates(
    buffer,
    bufferLineNumber
  ).map(withoutNextRowNumber)
  const softWrappedLogicalLine = buildWrappedLogicalLine(buffer, bufferLineNumber)
  const candidates = softWrappedLogicalLine
    ? [...hardWrappedCandidates, softWrappedLogicalLine]
    : hardWrappedCandidates
  return dedupeLogicalLines(candidates)
}

export function extractLogicalLineFileLinkReadings(
  logicalLine: WrappedLogicalLine,
  windowsHost = false
): TerminalFileLinkReadings {
  const readings = extractTerminalFileLinkReadings(logicalLine.text, windowsHost, {
    trimmedLineStart: (logicalLine.rows[0]?.columns[0] ?? 0) > 0,
    numstatEnd: logicalLine.numstatEnd
  })
  const { joinedPathEnd = Infinity } = logicalLine
  const isInJoinedPath = ({ startIndex }: ParsedTerminalFileLink): boolean =>
    startIndex < joinedPathEnd
  // Why: every join of a folder listing's rows reads as one more folder, so host checks would grow with rows squared.
  const hardWrapped = hasHardWrappedRows(logicalLine)
  const isOffered = (link: ParsedTerminalFileLink): boolean =>
    isInJoinedPath(link) && !(hardWrapped && NAMED_RELATIVE_FOLDER_PATTERN.test(link.pathText))
  return {
    links: readings.links.filter(isOffered),
    // Why: each spaced-path guess into the text after the joined path would cost a host file check.
    guesses: readings.guesses.filter(
      (guess) => isOffered(guess) && guess.endIndex <= joinedPathEnd
    ),
    repoRootGuesses: readings.repoRootGuesses.filter(isInJoinedPath)
  }
}

/** Unverified guesses specific enough to probe on a direct tap or cold click without a primary link covering the cell. */
export function isDirectTerminalFileLinkGuess(
  guess: Pick<ParsedTerminalFileLink, 'pathText' | 'displayText'>
): boolean {
  return (
    (guess.pathText.includes('$') && !/\s/.test(guess.pathText)) ||
    isTrailingProseFileUriGuess(guess.displayText)
  )
}

/** The readings covering the cell; a guess needs the host to find its file before anyone acts on it. */
export function findTerminalFileLinksAtBufferPosition(
  buffer: TerminalLinkBuffer,
  position: TerminalLinkBufferPosition,
  terminalColumns: number,
  windowsHost = false
): Record<keyof TerminalFileLinkReadings, TerminalFileLinkAtBufferPosition[]> {
  const links: TerminalFileLinkAtBufferPosition[] = []
  const guesses: TerminalFileLinkAtBufferPosition[] = []
  const repoRootGuesses: TerminalFileLinkAtBufferPosition[] = []
  for (const logicalLine of buildCandidateLogicalLinesForBufferPosition(buffer, position.y)) {
    const readings = extractLogicalLineFileLinkReadings(logicalLine, windowsHost)
    const covering = (parsed: ParsedTerminalFileLink): boolean => {
      const range = rangeForParsedFileLink(logicalLine, parsed.startIndex, parsed.endIndex)
      return range !== null && rangeContainsBufferPosition(range, position, terminalColumns)
    }
    for (const parsed of readings.links.filter(covering)) {
      links.push({ ...parsed, logicalLine })
    }
    for (const parsed of readings.guesses.filter(covering)) {
      guesses.push({ ...parsed, logicalLine })
    }
    for (const parsed of readings.repoRootGuesses.filter(covering)) {
      repoRootGuesses.push({ ...parsed, logicalLine })
    }
  }
  // Leave the clicked URI or line-start location and any shorter paths inside it to xterm.
  if (
    terminalRangeHasOscLink(buffer, { start: position, end: position }) &&
    [...links, ...guesses].some(({ displayText, logicalLine, startIndex, endIndex }) => {
      if (/^file:\//i.test(displayText)) {
        return true
      }
      const location = readLineStartLocation(logicalLine.text)
      return location?.startIndex === startIndex && location.endIndex === endIndex
    })
  ) {
    return { links: [], guesses: [], repoRootGuesses: [] }
  }
  return { links, guesses, repoRootGuesses }
}

function rangeContainsBufferPosition(
  range: TerminalLinkBufferRange,
  position: TerminalLinkBufferPosition,
  terminalColumns: number
): boolean {
  const lower = range.start.y * terminalColumns + range.start.x
  const upper = range.end.y * terminalColumns + range.end.x
  const current = position.y * terminalColumns + position.x
  return lower <= current && current <= upper
}
