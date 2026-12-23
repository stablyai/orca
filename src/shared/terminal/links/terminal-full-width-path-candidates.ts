import {
  LOCAL_PATH_CHAR,
  LOCAL_PATH_LOCATION,
  ROOTED_PATH_START_PATTERN,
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

/** Longer readings of a path that stops right at a full-width mark (`/tmp/一覧` in `/tmp/一覧（最新）.md`), which names and prose both use. */
export function growFullWidthPathRanges(
  lineText: string,
  path: DetectedTerminalFileLinkRange,
  rawEndIndex: number
): { ranges: DetectedTerminalFileLinkRange[]; endIndex: number } {
  const ranges: DetectedTerminalFileLinkRange[] = []
  const addRange = (range: DetectedTerminalFileLinkRange | null): void => {
    // oxlint-disable-next-line unicorn/prefer-at -- the phone's terminal WebView (Chrome 74) has no Array#at
    const longest = ranges[ranges.length - 1] ?? path
    if (range && range.endIndex > longest.endIndex) {
      ranges.push(range)
    }
  }
  let depth = 0
  let endIndex = rawEndIndex
  for (let marks = 0; marks < MAX_FULL_WIDTH_MARKS; marks += 1) {
    FULL_WIDTH_MARK_REGEX.lastIndex = endIndex
    const mark = FULL_WIDTH_MARK_REGEX.exec(lineText)?.[0]
    if (!mark) {
      break
    }
    const closes = FULL_WIDTH_CLOSERS.includes(mark)
    // Why: an unmatched closer (`（/tmp/a.txt）を確認`) wraps the path, so what follows is prose.
    if (closes && depth === 0) {
      break
    }
    const segmentStart = endIndex + 1
    // Why: `/tmp/a.txt：/tmp/b.txt` names two paths; only a closed folder name is followed by a separator.
    if (!closes && ROOTED_PATH_START_PATTERN.test(lineText.slice(segmentStart, segmentStart + 3))) {
      break
    }
    PATH_SEGMENT_REGEX.lastIndex = segmentStart
    const segment = PATH_SEGMENT_REGEX.exec(lineText)?.[0] ?? ''
    endIndex = segmentStart + segment.length
    depth += closes ? -1 : FULL_WIDTH_OPENERS.includes(mark) ? 1 : 0
    if (depth > 0) {
      continue
    }
    if (closes) {
      addRange({
        text: lineText.slice(path.startIndex, segmentStart),
        startIndex: path.startIndex,
        endIndex: segmentStart
      })
    }
    if (segment) {
      const range = trimTerminalPathBoundaryPunctuation(
        lineText.slice(path.startIndex, endIndex),
        path.startIndex
      )
      addRange(range && trimGluedNonAsciiProse(range))
      addRange(range)
    }
  }
  return { ranges, endIndex }
}
