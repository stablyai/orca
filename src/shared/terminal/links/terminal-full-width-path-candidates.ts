import {
  FILENAME_PATTERN,
  LOCAL_PATH_CHAR,
  LOCAL_PATH_LOCATION,
  ROOTED_PATH_START_PATTERN,
  hasPathSeparator,
  trimGluedNonAsciiProse,
  trimTerminalPathBoundaryPunctuation,
  type DetectedTerminalFileLinkRange
} from './terminal-file-link-detection-ranges'

const FULL_WIDTH_OPENERS = '（【「『'
const FULL_WIDTH_CLOSERS = '）】」』'
const FULL_WIDTH_MARK_REGEX = /[（）【】「」『』：＆\u3000]/y
const PATH_SEGMENT_REGEX = new RegExp(`${LOCAL_PATH_CHAR}*${LOCAL_PATH_LOCATION}`, 'uy')
// Why: CJK prose has no spaces, so without a cap every path would scan the rest of a long line.
const MAX_FULL_WIDTH_MARKS = 8

/** The closers still expected after `text`, innermost last; null once a closer doesn't match its opener. */
export function readOpenFullWidthBrackets(text: string, expectedClosers = ''): string | null {
  let expected = expectedClosers
  for (const char of text) {
    const opener = FULL_WIDTH_OPENERS.indexOf(char)
    if (opener !== -1) {
      expected += FULL_WIDTH_CLOSERS[opener]
    } else if (FULL_WIDTH_CLOSERS.includes(char)) {
      if (!expected.endsWith(char)) {
        return null
      }
      expected = expected.slice(0, -1)
    }
  }
  return expected
}

/** Index of the first `)` or `]` that `text` never opened, or -1. */
function unopenedAsciiCloserIndex(text: string): number {
  let parens = 0
  let squares = 0
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    parens += char === '(' ? 1 : char === ')' ? -1 : 0
    squares += char === '[' ? 1 : char === ']' ? -1 : 0
    if (parens < 0 || squares < 0) {
      return index
    }
  }
  return -1
}

/** Longer readings of a path that stops right at a full-width mark (`/tmp/一覧` in `/tmp/一覧（最新）.md`), which names and prose both use. */
export function growFullWidthPathRanges(
  lineText: string,
  path: DetectedTerminalFileLinkRange,
  rawEndIndex: number
): { ranges: DetectedTerminalFileLinkRange[]; endIndex: number; expectedClosers: string } {
  const ranges: DetectedTerminalFileLinkRange[] = []
  // Why: a wrapping closer (`(/tmp/a.txt)【note】`) ends the path; one opened inside it (`/tmp/a(1)【b】.md`) doesn't.
  if (unopenedAsciiCloserIndex(lineText.slice(path.startIndex, rawEndIndex)) !== -1) {
    return { ranges, endIndex: rawEndIndex, expectedClosers: '' }
  }
  const addRange = (range: DetectedTerminalFileLinkRange | null): void => {
    // oxlint-disable-next-line unicorn/prefer-at -- the phone's terminal WebView (Chrome 74) has no Array#at
    const longest = ranges[ranges.length - 1] ?? path
    if (range && range.endIndex > longest.endIndex) {
      ranges.push(range)
    }
  }
  const relative = !ROOTED_PATH_START_PATTERN.test(path.text)
  let pastFilename = false
  let expectedClosers = ''
  let endIndex = rawEndIndex
  for (let marks = 0; marks < MAX_FULL_WIDTH_MARKS; marks += 1) {
    FULL_WIDTH_MARK_REGEX.lastIndex = endIndex
    const mark = FULL_WIDTH_MARK_REGEX.exec(lineText)?.[0]
    if (!mark) {
      break
    }
    pastFilename ||=
      relative &&
      !expectedClosers &&
      FILENAME_PATTERN.test(lineText.slice(path.startIndex, endIndex))
    const closes = FULL_WIDTH_CLOSERS.includes(mark)
    const nextExpectedClosers = readOpenFullWidthBrackets(mark, expectedClosers)
    // Why: an unmatched closer (`（/tmp/a.txt）を確認`) wraps the path, so what follows is prose.
    if (nextExpectedClosers === null) {
      break
    }
    const segmentStart = endIndex + 1
    // Why: `/tmp/a.txt：/tmp/b.txt` names two paths; only a closed folder name is followed by a separator.
    if (!closes && ROOTED_PATH_START_PATTERN.test(lineText.slice(segmentStart, segmentStart + 3))) {
      break
    }
    PATH_SEGMENT_REGEX.lastIndex = segmentStart
    const segment = PATH_SEGMENT_REGEX.exec(lineText)?.[0] ?? ''
    // Why: relative paths come in lists (`src/a.ts：src/b.ts`), and each guess costs a host file check.
    if (pastFilename && hasPathSeparator(segment)) {
      break
    }
    endIndex = segmentStart + segment.length
    expectedClosers = nextExpectedClosers
    const closerIndex = unopenedAsciiCloserIndex(lineText.slice(path.startIndex, endIndex))
    if (closerIndex !== -1) {
      // Why: ending before the closer also stops growth across the next space (`(/tmp/a【b】.md) end`).
      endIndex = path.startIndex + closerIndex
    }
    if (expectedClosers) {
      if (closerIndex !== -1) {
        break
      }
      continue
    }
    if (closes && endIndex >= segmentStart) {
      addRange({
        text: lineText.slice(path.startIndex, segmentStart),
        startIndex: path.startIndex,
        endIndex: segmentStart
      })
    }
    if (endIndex > segmentStart) {
      const range = trimTerminalPathBoundaryPunctuation(
        lineText.slice(path.startIndex, endIndex),
        path.startIndex
      )
      addRange(range && trimGluedNonAsciiProse(range))
      addRange(range)
    }
    if (closerIndex !== -1) {
      break
    }
  }
  return { ranges, endIndex, expectedClosers }
}
