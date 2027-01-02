import type { DetectedTerminalFileLinkRange } from './terminal-file-link-detection-ranges'

type LsListingMarkStatus = 'allow-extensionless' | 'allow-known' | 'reject'

// Matches `ls -l` / `eza -l` mode prefixes; capture file type and 9-char permission bits.
const LS_LONG_LISTING_PREFIX =
  /^ *(?:\d+(?:[.,]\d+)?[A-Za-z]{0,3} +){0,2}([-.dlbcpsD])([r-][w-][xsStT-][r-][w-][xsStT-][r-][w-][xsStT-])[.+@]?\s/
const LS_SIZE_TOKEN = String.raw`\d+(?:[.,\u00a0]\d+)*[A-Za-z]{0,3}`
// Escape non-ASCII code points so the bundled chunk stays 1-byte Latin-1 in V8.
const LS_MONTH_TOKEN = '(?:\\p{L}[\\p{L}\\p{M}]*\\.?|\\d{1,2}[\\u6708\\uc6d4])'
const LS_DAY_TOKEN = '(?:3[01]|[12]\\d|0?[1-9])[.,\\u65e5\\uc77c]?'
const LS_HM_TOKEN = String.raw`(?:[01]?\d|2[0-3]):[0-5]\d(?:[AP]M)?`
const LS_HMS_TOKEN = String.raw`(?:[01]?\d|2[0-3]):[0-5]\d:[0-5]\d(?:[AP]M)?`
const LS_YEAR_TOKEN = String.raw`(?:19|2[01])\d{2}`
const LS_ISO_MONTH_DAY = String.raw`(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])`
const LS_SLASH_MONTH_DAY = String.raw`(?:0[1-9]|1[0-2])/(?:0[1-9]|[12]\d|3[01])`
const LS_DOT_MONTH = String.raw`(?:1[0-2]|0?[1-9])`
const LS_DOT_DAY = String.raw`(?:3[01]|[12]\d|0?[1-9])`
const LS_ISO_TIME_SUFFIX = String.raw`(?:[ T](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:[.,]\d+)?(?:Z|[ \t]*[+-]\d{2}:?\d{2})?)?)?`
const LS_TIME_OR_YEAR = String.raw`(?:${LS_HMS_TOKEN}(?:[ \t]+${LS_YEAR_TOKEN})?|${LS_HM_TOKEN}|${LS_YEAR_TOKEN})`
const LS_TIMESTAMP = `(?:\\d{4}-${LS_ISO_MONTH_DAY}${LS_ISO_TIME_SUFFIX}|\\d{4}/${LS_SLASH_MONTH_DAY}${LS_ISO_TIME_SUFFIX}|${LS_ISO_MONTH_DAY}[ \\t]+(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d)?|\\d{4}[\\u5e74\\ub144][ \\t]*\\d{1,2}[\\u6708\\uc6d4][ \\t]*\\d{1,2}[\\u65e5\\uc77c](?:[ \\t]+${LS_HMS_TOKEN}|[ \\t]+${LS_HM_TOKEN})?|\\d{4}\\.[ \\t]*${LS_DOT_MONTH}\\.[ \\t]*${LS_DOT_DAY}\\.?(?:[ \\t]+${LS_HMS_TOKEN}|[ \\t]+${LS_HM_TOKEN})?|${LS_DOT_DAY}\\.[ \\t]*${LS_DOT_MONTH}\\.[ \\t]*${LS_YEAR_TOKEN}\\.?(?:[ \\t]+${LS_HMS_TOKEN}|[ \\t]+${LS_HM_TOKEN})?|${LS_MONTH_TOKEN}[ \\t]+${LS_DAY_TOKEN}[ \\t]+${LS_TIME_OR_YEAR}|${LS_DAY_TOKEN}[ \\t]+${LS_MONTH_TOKEN}[ \\t]+${LS_TIME_OR_YEAR})`
// GNU ls adds an alignment space after timestamps when any sibling is quoted, or pads shorter iso dates.
// Standard `ls -l`: links, 0-5 owner/group/author/flags/context columns, size, then timestamp.
const LS_LONG_LISTING_HEADER_REGEX = new RegExp(
  String.raw`[ \t]*\d+[ \t]+(?:\S+[ \t]+){0,5}?${LS_SIZE_TOKEN}[ \t]+${LS_TIMESTAMP}[ \t]+`,
  'uy'
)
// `eza -l`: omits links by default, puts size before user/group, and may add extra timestamps, `--git`, or `--icons`.
const EZA_GIT_STATUS = String.raw`(?:--|-[NMDRTIU]|[NMDRTIU]-|[NMDRTU][MDTU])`
const EZA_LONG_LISTING_HEADER_REGEX = new RegExp(
  String.raw`[ \t]*(?:\S+[ \t]+){0,6}?(?:${LS_TIMESTAMP}[ \t]+){1,3}(?:${EZA_GIT_STATUS}[ \t]+)?(?:\p{Co}[ \t]+)?`,
  'uy'
)
const LS_MODE_TOKEN_PATTERN = /^[-.dlbcpsD][r-][w-][xsStT-][r-][w-][xsStT-][r-][w-][xsStT-][.+@]?$/
const LS_COLUMN_ENTRY_BODY = /^\.*[\p{L}\p{N}_$@](?:[\p{L}\p{N}\p{M}._+$,~@-]|#(?=[\p{L}\p{N}]))*$/u
const LS_CLASSIFIER_MARKS = new Set(['/', '*', '@', '=', '|'])
const TRAILING_FILENAME_CHAR = /[\p{L}\p{N}\p{M}]$/u

function isSpaceOrTab(char: string | undefined): boolean {
  return char === ' ' || char === '\t'
}

function execStickyAt(regex: RegExp, text: string, start: number): number | null {
  regex.lastIndex = start
  const match = regex.exec(text)
  return match ? start + match[0].length : null
}

function readLongListingNameStart(
  lineText: string,
  start: number,
  fileType: string
): number | null {
  if (fileType === '.') {
    return execStickyAt(EZA_LONG_LISTING_HEADER_REGEX, lineText, start)
  }
  const lsNameStart = execStickyAt(LS_LONG_LISTING_HEADER_REGEX, lineText, start)
  if (lsNameStart !== null || fileType !== 'l') {
    return lsNameStart
  }
  return execStickyAt(EZA_LONG_LISTING_HEADER_REGEX, lineText, start)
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
export function createLsListingMarkClassifier(
  lineText: string,
  allowExtensionless = true
): (range: DetectedTerminalFileLinkRange) => LsListingMarkStatus {
  let longListingPrefix:
    | {
        end: number
        fileType: string
        allowsFileMarks: boolean
        nameStart: number | null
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
        const allowsFileMarks =
          fileType === 'l' || ((fileType === '-' || fileType === '.') && /[xst]/.test(perms))
        let lineContentEnd = lineText.length
        while (lineContentEnd > end && isSpaceOrTab(lineText[lineContentEnd - 1])) {
          lineContentEnd -= 1
        }
        const arrowIndex = fileType === 'l' ? lineText.indexOf(' -> ', end) : -1
        const parsedNameStart = allowsFileMarks
          ? readLongListingNameStart(lineText, end, fileType)
          : null
        const nameStart =
          parsedNameStart !== null && (arrowIndex === -1 || parsedNameStart <= arrowIndex)
            ? parsedNameStart
            : null
        longListingPrefix = {
          end,
          fileType,
          allowsFileMarks,
          nameStart,
          arrowIndex,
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

  const allowedStatus: LsListingMarkStatus = allowExtensionless
    ? 'allow-extensionless'
    : 'allow-known'

  return (range: DetectedTerminalFileLinkRange): LsListingMarkStatus => {
    const prefix = getLongListingPrefix()
    if (prefix !== null) {
      if (
        !prefix.allowsFileMarks ||
        range.startIndex < prefix.end ||
        !isSpaceOrTab(lineText[range.startIndex - 1])
      ) {
        return 'reject'
      }
      const atLineEnd = range.endIndex === prefix.lineContentEnd
      if (
        prefix.fileType === 'l' &&
        prefix.arrowIndex !== -1 &&
        range.startIndex > prefix.arrowIndex
      ) {
        return range.startIndex === prefix.arrowIndex + 4 && atLineEnd ? allowedStatus : 'reject'
      }
      if (prefix.nameStart !== null && range.startIndex !== prefix.nameStart) {
        return 'reject'
      }
      // Unparsed headers still allow dotted/known marks at line end (or before ` -> `), never extensionless.
      const status = prefix.nameStart === null ? 'allow-known' : allowedStatus
      if (prefix.fileType === 'l') {
        const atNameEnd =
          prefix.arrowIndex === -1 ? atLineEnd : range.endIndex === prefix.arrowIndex
        return range.text.endsWith('@') && atNameEnd ? status : 'reject'
      }
      return range.text.endsWith('*') && atLineEnd ? status : 'reject'
    }
    if (!allowExtensionless) {
      return 'allow-known'
    }
    const unquotedStarts = getColumnUnquotedStarts()
    if (!unquotedStarts || !unquotedStarts.has(range.startIndex)) {
      return 'allow-known'
    }
    const after = lineText[range.endIndex]
    return after === undefined || isSpaceOrTab(after) ? 'allow-extensionless' : 'allow-known'
  }
}
