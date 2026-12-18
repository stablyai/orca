import { isWindowsAbsolutePathLike } from '../../file-access/cross-platform-path'
import { TERMINAL_HTTP_URL_MAX_LENGTH } from './terminal-http-link-limits'
import { translateLineWithColumns, type WrappedLogicalLine } from './wrapped-terminal-link-ranges'
import type { TerminalLinkBuffer, TerminalLinkBufferLine } from './terminal-link-buffer'

const HTTP_SCHEME_PATTERN = /https?:\/\//i
const HTTP_SCHEME_START_PATTERN = /^https?:\/\//i
const HTTP_STATUS_ROW_PATTERN = /^HTTP\/\d(?:\.\d)?:\d{3}(?:\s|$)/i
const VERTICAL_LAYOUT_FRAME_PATTERN = /[│┃║╎╏┆┇┊┋|]/
const EMPTY_LABEL_ROW_PATTERN = /^[^\s:][^:]*:$/
const LABEL_WITH_SPACING_ROW_PATTERN = /^[^\s:][^:]*:\s/
const NON_BLANK_ROW_PATTERN = /\S/
const SINGLE_TOKEN_ROW_PATTERN = /^ *\S+\s*$/

function maxEdgeWrappedHttpRows(lineLength: number, padding: number): number {
  // Width-2 cells give at least floor(columns / 2) characters per continued row; add two fragment rows to bound scanning by URL length.
  const symmetricWidth = lineLength - padding * 2
  // A symmetric content area must fit at least "http://" to contain a start row.
  const contentWidth = symmetricWidth >= 7 ? symmetricWidth : lineLength - padding
  const minCharsPerFullRow = Math.max(1, Math.floor(contentWidth / 2))
  return Math.ceil(TERMINAL_HTTP_URL_MAX_LENGTH / minCharsPerFullRow) + 2
}

type TrimmedTranslatedLine = {
  text: string
  sourceText: string
  columns: number[]
  lineLength: number
  padding: number
  hasWrittenRightPadding: boolean
}

function trimRightTranslatedLine(line: TerminalLinkBufferLine): TrimmedTranslatedLine | null {
  const translated = translateLineWithColumns(line)
  const endIndex = translated.text.trimEnd().length
  if (!endIndex) {
    return null
  }
  return {
    text: translated.text.slice(0, endIndex),
    sourceText: translated.text,
    columns: translated.columns.slice(0, endIndex + 1),
    lineLength: line.length,
    padding: translated.text.match(/^ */)?.[0].length ?? 0,
    hasWrittenRightPadding:
      typeof line.getCell !== 'function' || line.getCell(line.length - 1)?.getChars?.() === ' '
  }
}

function isAsciiWordCode(code: number): boolean {
  return /[A-Za-z0-9_]/.test(String.fromCharCode(code))
}

function findHttpSchemeIndex(text: string): number {
  let searchStart = text.search(/\S+\s*$/)
  if (searchStart === -1) {
    return -1
  }
  while (searchStart < text.length) {
    const relativeIndex = text.slice(searchStart).search(HTTP_SCHEME_PATTERN)
    if (relativeIndex === -1) {
      return -1
    }
    const schemeIndex = searchStart + relativeIndex
    if (schemeIndex === 0 || !isAsciiWordCode(text.charCodeAt(schemeIndex - 1))) {
      return schemeIndex
    }
    searchStart = schemeIndex + 1
  }
  return -1
}

function isNonUrlContinuationRow(
  nextRow: TrimmedTranslatedLine,
  padding: number,
  rightPadding: number,
  urlText: string,
  allowFormatListContinuation: boolean
): boolean {
  // oxlint-disable-next-line unicorn/prefer-at -- the phone's terminal WebView (Chrome 74) has no Array#at
  const nextColumnAfterText: number | undefined = nextRow.columns[nextRow.columns.length - 1]
  const nextRowText = nextRow.text.slice(padding)
  const nextRowReachesEdge =
    nextColumnAfterText !== undefined && nextColumnAfterText >= nextRow.lineLength - rightPadding
  const trimmedNext = nextRowText.trimStart()
  const isPathContinuation = trimmedNext.startsWith('//') && urlHasStartedItsPath(urlText)
  const isLabelRow =
    LABEL_WITH_SPACING_ROW_PATTERN.test(nextRowText) ||
    ((EMPTY_LABEL_ROW_PATTERN.test(nextRowText) || HTTP_STATUS_ROW_PATTERN.test(nextRowText)) &&
      !nextRowReachesEdge)
  return (
    isLabelRow ||
    HTTP_SCHEME_START_PATTERN.test(trimmedNext) ||
    (isWindowsAbsolutePathLike(trimmedNext) && !allowFormatListContinuation && !isPathContinuation)
  )
}

function urlFragmentFromTranslatedRow(
  translated: TrimmedTranslatedLine,
  startIndex: number,
  stripLeadingWhitespace: boolean
): { text: string; columns: number[] } {
  const rawFragment = translated.text.slice(startIndex)
  const indent = stripLeadingWhitespace ? rawFragment.length - rawFragment.trimStart().length : 0
  return {
    text: rawFragment.slice(indent),
    columns: translated.columns.slice(startIndex + indent)
  }
}

function urlHasStartedItsPath(url: string): boolean {
  return /^https?:\/\/[^/?#]+[/?#]/i.test(url)
}

function isSafeAuthorityContinuation(urlText: string, nextText: string): boolean {
  const host = /^https?:\/\/(.*)$/i.exec(urlText)?.[1]
  return Boolean(
    host &&
    nextText.startsWith('.') &&
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*(?:[/?#]\S*)?$/i.test(
      `${host}${nextText}`
    )
  )
}

function isPowerShellFormatListHangingIndent(
  startRow: TrimmedTranslatedLine,
  nextRow: TrimmedTranslatedLine,
  padding: number,
  urlText: string
): boolean {
  const schemeIndex = findHttpSchemeIndex(startRow.text)
  const remainder = nextRow.text.slice(padding)
  return (
    schemeIndex > startRow.padding &&
    LABEL_WITH_SPACING_ROW_PATTERN.test(startRow.text.slice(startRow.padding, schemeIndex)) &&
    nextRow.padding === schemeIndex &&
    nextRow.padding === padding &&
    remainder.length > 0 &&
    !/\s/.test(remainder) &&
    urlHasStartedItsPath(urlText)
  )
}

function rowsCanContinueAtTerminalEdge(
  row: TrimmedTranslatedLine,
  startRow: TrimmedTranslatedLine,
  nextRow: TrimmedTranslatedLine,
  padding: number,
  rightPadding: number,
  urlText: string
): boolean {
  // oxlint-disable-next-line unicorn/prefer-at -- the phone's terminal WebView (Chrome 74) has no Array#at
  const columnAfterText: number | undefined = row.columns[row.columns.length - 1]
  const isNearTerminalEdge =
    columnAfterText !== undefined && columnAfterText >= row.lineLength - rightPadding - 1
  const isFormatListContinuation =
    !row.hasWrittenRightPadding &&
    isNearTerminalEdge &&
    isPowerShellFormatListHangingIndent(startRow, nextRow, padding, urlText)
  // A cursor-positioned label is not continuation evidence even after an edge-ending URL.
  if (isNonUrlContinuationRow(nextRow, padding, rightPadding, urlText, isFormatListContinuation)) {
    return false
  }
  // Format-List alignment plus an unwritten final cell near the edge identifies wrapped values.
  if (isFormatListContinuation) {
    return true
  }
  // Other hard-newline continuations need an ended authority and terminal-edge evidence.
  if (
    (rightPadding > 0 && !row.hasWrittenRightPadding) ||
    (!urlHasStartedItsPath(urlText) &&
      !isSafeAuthorityContinuation(urlText, nextRow.text.slice(padding)))
  ) {
    return false
  }
  if (nextRow.padding !== padding) {
    return false
  }
  const rightEdge = row.lineLength - rightPadding
  if (
    columnAfterText === undefined ||
    columnAfterText < rightEdge - 1 ||
    columnAfterText > rightEdge
  ) {
    return false
  }
  const firstColumn = nextRow.columns[padding]
  const nextColumn = nextRow.columns.find((column) => column > (firstColumn ?? Infinity))
  return (
    columnAfterText >= rightEdge ||
    (firstColumn !== undefined && nextColumn !== undefined && nextColumn - firstColumn > 1)
  )
}

export function buildEdgeWrappedHttpLogicalLineCandidates(
  buffer: TerminalLinkBuffer,
  bufferLineNumber: number
): WrappedLogicalLine[] {
  // Without xterm wrap metadata, join at the terminal edge and also join PowerShell hanging-indent or cut-off remainders.
  const currentY = bufferLineNumber - 1
  const currentLine = buffer.getLine(currentY)
  if (!currentLine) {
    return []
  }
  const currentPadding = currentLine.translateToString(false).match(/^ */)?.[0].length ?? 0
  if (currentPadding === currentLine.length) {
    return []
  }
  const maxRows = maxEdgeWrappedHttpRows(currentLine.length, currentPadding)

  const candidates: WrappedLogicalLine[] = []
  const translatedLines = new Map<number, TrimmedTranslatedLine | null>()
  const getTranslatedLine = (rowY: number): TrimmedTranslatedLine | null => {
    if (translatedLines.has(rowY)) {
      return translatedLines.get(rowY) ?? null
    }
    const line = buffer.getLine(rowY)
    const translated = line ? trimRightTranslatedLine(line) : null
    translatedLines.set(rowY, translated)
    return translated
  }
  const minY = Math.max(0, currentY - maxRows + 1)
  let laterRowText: string | undefined
  for (let startY = currentY; startY >= minY; startY--) {
    // Earlier starts must continue through the later row: frame-free, and one token unless it is the hovered row.
    if (
      startY < currentY &&
      (!laterRowText ||
        VERTICAL_LAYOUT_FRAME_PATTERN.test(laterRowText) ||
        !(startY + 1 === currentY ? NON_BLANK_ROW_PATTERN : SINGLE_TOKEN_ROW_PATTERN).test(
          laterRowText
        ))
    ) {
      break
    }
    const startText = buffer.getLine(startY)?.translateToString(false)
    laterRowText = startText
    const schemeIndex = startText ? findHttpSchemeIndex(startText) : -1
    if (!startText || schemeIndex === -1 || VERTICAL_LAYOUT_FRAME_PATTERN.test(startText)) {
      continue
    }
    const start = getTranslatedLine(startY)
    if (!start) {
      continue
    }
    const rightPadding =
      // oxlint-disable-next-line unicorn/prefer-at -- the phone's terminal WebView (Chrome 74) has no Array#at
      start.columns[start.columns.length - 1] === start.lineLength ? 0 : start.padding
    const continuationPadding = getTranslatedLine(startY + 1)?.padding ?? start.padding
    if (
      continuationPadding !== 0 &&
      (continuationPadding < start.padding ||
        continuationPadding > (start.columns[schemeIndex] ?? start.padding))
    ) {
      continue
    }

    let text = ''
    let exceedsLengthLimit = false
    const rows: WrappedLogicalLine['rows'] = []
    for (let rowY = startY; rowY < startY + maxRows; rowY++) {
      const line = buffer.getLine(rowY)
      const translated = getTranslatedLine(rowY)
      if (!line || !translated || VERTICAL_LAYOUT_FRAME_PATTERN.test(translated.text)) {
        break
      }
      if (
        rows.length > 0 &&
        !line.isWrapped &&
        !rowsCanContinueAtTerminalEdge(
          getTranslatedLine(rowY - 1)!,
          start,
          translated,
          continuationPadding,
          rightPadding,
          text
        )
      ) {
        break
      }
      const fragmentStartIndex =
        rowY === startY ? schemeIndex : line.isWrapped ? 0 : continuationPadding
      const fragment = urlFragmentFromTranslatedRow(
        translated,
        fragmentStartIndex,
        rowY > startY && !line.isWrapped
      )
      if (!fragment.text) {
        break
      }
      const whitespaceIndex = fragment.text.search(/\s/)
      const possibleUrlFragmentLength =
        whitespaceIndex === -1 ? fragment.text.length : whitespaceIndex
      if (text.length + possibleUrlFragmentLength > TERMINAL_HTTP_URL_MAX_LENGTH) {
        exceedsLengthLimit = true
        break
      }

      rows.push({
        y: rowY,
        text: fragment.text,
        sourceText: translated.sourceText,
        columns: fragment.columns,
        startIndex: text.length,
        isWrapped: line.isWrapped,
        lineLength: line.length
      })
      text += fragment.text
      if (whitespaceIndex !== -1) {
        break
      }
    }
    // oxlint-disable-next-line unicorn/prefer-at -- the phone's terminal WebView (Chrome 74) has no Array#at
    if (!exceedsLengthLimit && rows.length > 1 && rows[rows.length - 1].y >= currentY) {
      candidates.push({
        text,
        rows,
        fingerprint: `edge-http:${rows.map((row) => `${row.y}:${row.sourceText}`).join('\0')}`
      })
    }
  }

  return candidates.sort(
    (left, right) => right.rows.length - left.rows.length || right.text.length - left.text.length
  )
}
