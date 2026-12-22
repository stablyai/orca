import type { DetectedTerminalFileLinkRange } from './terminal-file-link-detection-ranges'

// Matches `ls -l` / `eza -l` mode prefixes; capture file type and 9-char permission bits.
const LS_LONG_LISTING_PREFIX =
  /^ *(?:\d+(?:[.,]\d+)?[A-Za-z]? +){0,2}([-.dlbcpsD])([r-][w-][xsStT-][r-][w-][xsStT-][r-][w-][xsStT-])[.+@]?\s/
const LS_MODE_TOKEN_PATTERN = /^[-.dlbcpsD][r-][w-][xsStT-][r-][w-][xsStT-][r-][w-][xsStT-][.+@]?$/
const LS_COLUMN_ENTRY_BODY = /^\.?[\p{L}\p{N}_$@][\p{L}\p{N}\p{M}._+$,~@-]*$/u
const LS_CLASSIFIER_MARKS = new Set(['/', '*', '@', '=', '|'])
const TRAILING_FILENAME_CHAR = /[\p{L}\p{N}\p{M}]$/u

function isSpaceOrTab(char: string | undefined): boolean {
  return char === ' ' || char === '\t'
}

function readLsColumnEntryEnd(
  lineText: string,
  start: number
): { end: number; hasMark: boolean; quoted: boolean } | null {
  const first = lineText[start]
  if (first === "'" || first === '"') {
    const close = lineText.indexOf(first, start + 1)
    if (close === -1 || close === start + 1) {
      return null
    }
    if (first === '"') {
      // GNU ls uses double quotes only when a filename contains a literal single quote.
      const innerSingleQuote = lineText.indexOf("'", start + 1)
      if (innerSingleQuote === -1 || innerSingleQuote > close) {
        return null
      }
    }
    const next = lineText[close + 1]
    const hasMark = next !== undefined && LS_CLASSIFIER_MARKS.has(next)
    const end = hasMark ? close + 2 : close + 1
    return end === lineText.length || isSpaceOrTab(lineText[end])
      ? { end, hasMark, quoted: true }
      : null
  }

  let end = start
  while (end < lineText.length && !isSpaceOrTab(lineText[end])) {
    end += 1
  }
  const token = lineText.slice(start, end)
  if (LS_MODE_TOKEN_PATTERN.test(token)) {
    return null
  }
  const last = token.slice(-1)
  const hasMark = LS_CLASSIFIER_MARKS.has(last)
  const body = hasMark ? token.slice(0, -1) : token
  if (body === '.' || body === '..') {
    return !hasMark || last === '/' ? { end, hasMark, quoted: false } : null
  }
  if (!LS_COLUMN_ENTRY_BODY.test(body)) {
    return null
  }
  if (hasMark && !TRAILING_FILENAME_CHAR.test(body)) {
    return null
  }
  return { end, hasMark, quoted: false }
}

function readLsColumnUnquotedStarts(lineText: string): Set<number> | null {
  let index = 0
  const hasLeadingSpace = lineText[0] === ' '
  if (hasLeadingSpace) {
    index = 1
  }
  if (index >= lineText.length || isSpaceOrTab(lineText[index])) {
    return null
  }

  let entryCount = 0
  let hasWideGap = false
  let hasSingleSpaceGap = false
  const unquotedStarts = new Set<number>()

  while (index < lineText.length) {
    const entryStart = index
    const entry = readLsColumnEntryEnd(lineText, entryStart)
    if (!entry) {
      return null
    }
    entryCount += 1
    if (!entry.quoted) {
      unquotedStarts.add(entryStart)
    }
    index = entry.end
    if (index >= lineText.length) {
      break
    }
    const gapStart = index
    while (index < lineText.length && isSpaceOrTab(lineText[index])) {
      index += 1
    }
    if (index >= lineText.length) {
      break
    }
    if (index - gapStart >= 2 || lineText[gapStart] === '\t') {
      hasWideGap = true
    } else {
      // BSD/macOS colorized `ls -GF` and busybox `ls -F` pad the widest marked column with one space.
      if (!entry.hasMark) {
        return null
      }
      hasSingleSpaceGap = true
    }
  }

  // GNU ls single-space quote alignment only occurs on multi-column rows; single-token ` char*` is a diff context line.
  if (hasLeadingSpace && entryCount < 2) {
    return null
  }
  if (hasSingleSpaceGap && !hasWideGap) {
    return null
  }
  return unquotedStarts.size > 0 ? unquotedStarts : null
}

// Extensionless `word*` / `word@` appears in code, globs and prose; require `ls -F` column or `-lF` shape.
export function createLsListingTokenChecker(
  lineText: string
): (range: DetectedTerminalFileLinkRange) => boolean {
  let longListingPrefix:
    | {
        end: number
        fileType: string
        allowsFileMarks: boolean
        arrowIndex: number
        lineContentEnd: number
      }
    | null
    | undefined
  let columnUnquotedStarts: Set<number> | null | undefined

  const getLongListingPrefix = () => {
    if (longListingPrefix === undefined) {
      const match = LS_LONG_LISTING_PREFIX.exec(lineText)
      if (match) {
        const end = match[0].length
        const fileType = match[1]
        const perms = match[2]
        let lineContentEnd = lineText.length
        while (lineContentEnd > end && isSpaceOrTab(lineText[lineContentEnd - 1])) {
          lineContentEnd -= 1
        }
        longListingPrefix = {
          end,
          fileType,
          allowsFileMarks:
            fileType === 'l' || ((fileType === '-' || fileType === '.') && /[xst]/.test(perms)),
          arrowIndex: fileType === 'l' ? lineText.indexOf(' -> ', end) : -1,
          lineContentEnd
        }
      } else {
        longListingPrefix = null
      }
    }
    return longListingPrefix
  }

  const getColumnUnquotedStarts = (): Set<number> | null => {
    if (columnUnquotedStarts === undefined) {
      columnUnquotedStarts = readLsColumnUnquotedStarts(lineText)
    }
    return columnUnquotedStarts
  }

  return (range: DetectedTerminalFileLinkRange): boolean => {
    const prefix = getLongListingPrefix()
    if (prefix !== null) {
      if (
        !prefix.allowsFileMarks ||
        range.startIndex < prefix.end ||
        !isSpaceOrTab(lineText[range.startIndex - 1])
      ) {
        return false
      }
      const atLineEnd = range.endIndex === prefix.lineContentEnd
      if (prefix.fileType === 'l') {
        if (prefix.arrowIndex === -1) {
          return atLineEnd
        }
        return (
          range.endIndex === prefix.arrowIndex ||
          (range.startIndex === prefix.arrowIndex + 4 && atLineEnd)
        )
      }
      return range.text.endsWith('*') && atLineEnd
    }
    const unquotedStarts = getColumnUnquotedStarts()
    if (!unquotedStarts || !unquotedStarts.has(range.startIndex)) {
      return false
    }
    const after = lineText[range.endIndex]
    return after === undefined || isSpaceOrTab(after)
  }
}
