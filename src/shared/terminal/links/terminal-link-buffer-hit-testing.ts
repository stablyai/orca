import { buildTerminalHttpLogicalLines, hasHardWrappedRows } from './terminal-http-logical-lines'
import { extractTerminalHttpLinks } from './terminal-http-url-extraction'
import { NAMED_RELATIVE_FOLDER_PATTERN } from './terminal-file-link-detection-ranges'
import { dedupeLogicalLines } from './terminal-link-logical-line-deduplication'
import { rangeForParsedLinkOnRow } from './terminal-link-row-range'
import {
  extractTerminalFileLinkReadings,
  type ParsedTerminalFileLink,
  type TerminalFileLinkReadings
} from './terminal-links'
import { terminalLogicalLinkHasOscLink } from './terminal-osc-link-cells'
import {
  buildHardWrappedPathLogicalLineCandidates,
  buildWrappedLogicalLine,
  rangeForParsedFileLink,
  type WrappedLogicalLine
} from './wrapped-terminal-link-ranges'
import type { TerminalLinkBuffer, TerminalLinkBufferRange } from './terminal-link-buffer'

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

export function buildCandidateLogicalLinesForBufferPosition(
  buffer: TerminalLinkBuffer,
  bufferLineNumber: number
): WrappedLogicalLine[] {
  const hardWrappedCandidates = buildHardWrappedPathLogicalLineCandidates(buffer, bufferLineNumber)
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
