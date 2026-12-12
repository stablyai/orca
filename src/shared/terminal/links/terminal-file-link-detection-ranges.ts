import { parseExplicitFileLinkTarget } from '../../file-links/explicit-file-link-target'
import { splitPathLineHash } from './terminal-file-url-target'
import type { ParsedTerminalFileLink } from './terminal-links'

const LEADING_TRIM_CHARS = new Set(['(', '[', '{', '"', "'"])
const TRAILING_TRIM_CHARS = new Set([')', ']', '}', '"', "'", ',', ';', '.', ':'])

export const ROOTED_PATH_START_PATTERN = /^(?:~[\\/]|[\\/]|\.{1,2}[\\/]|[A-Za-z]:[\\/])/

export type DetectedTerminalFileLinkRange = {
  startIndex: number
  endIndex: number
  text: string
}

export function hasPathSeparator(text: string): boolean {
  return text.includes('/') || text.includes('\\')
}

// Why: an unmatched `)` closes a wrapper around the path, so anything after it is prose.
export function readParenthesizedTerminalPathRange(
  value: string,
  startIndex: number
): DetectedTerminalFileLinkRange | null {
  let depth = 0
  for (let index = 0; index < value.length; index++) {
    if (value[index] === '(') {
      depth++
    } else if (value[index] === ')') {
      if (depth === 0) {
        const range = trimTerminalPathBoundaryPunctuation(value.slice(0, index), startIndex)
        return range && hasPathSeparator(range.text) ? range : null
      }
      depth--
    }
  }
  return null
}

const PARENTHESIZED_LOCATION_PATTERN =
  /\((0*[1-9]\d*)(?:,\s?(0*[1-9]\d*))?\)(?=[:\s)\]},;"'`]|\.(?:\s|$)|$)/y

// tsc and MSBuild print a location as `src/a.ts(12,5): error`.
export function readParenthesizedLocationLink(
  lineText: string,
  path: DetectedTerminalFileLinkRange
): ParsedTerminalFileLink | null {
  if (!/\.\w+$/.test(path.text)) {
    return null
  }
  PARENTHESIZED_LOCATION_PATTERN.lastIndex = path.endIndex
  const match = PARENTHESIZED_LOCATION_PATTERN.exec(lineText)
  if (!match) {
    return null
  }
  return {
    pathText: path.text,
    line: Number(match[1]),
    column: match[2] === undefined ? null : Number(match[2]),
    startIndex: path.startIndex,
    endIndex: path.endIndex + match[0].length,
    displayText: path.text + match[0]
  }
}

// The path part of `src/a.ts(12`; the trimmed range has already lost its closing parenthesis.
export function cutBeforeParenthesizedLocation(
  range: DetectedTerminalFileLinkRange
): DetectedTerminalFileLinkRange | null {
  const end = range.text.search(/\(\d+$/)
  return end > 0
    ? { ...range, text: range.text.slice(0, end), endIndex: range.startIndex + end }
    : null
}

export function trimTerminalPathBoundaryPunctuation(
  value: string,
  startIndex: number
): DetectedTerminalFileLinkRange | null {
  let start = 0
  let end = value.length
  while (start < end && LEADING_TRIM_CHARS.has(value[start])) {
    start += 1
  }
  while (end > start && TRAILING_TRIM_CHARS.has(value[end - 1])) {
    end -= 1
  }
  if (start >= end) {
    return null
  }
  return {
    text: value.slice(start, end),
    startIndex: startIndex + start,
    endIndex: startIndex + end
  }
}

// Why: Korean, Japanese and Chinese glue a particle onto the path (`src/a.ts를`); cut where the ASCII name ends.
export function trimGluedNonAsciiProse(
  range: DetectedTerminalFileLinkRange
): DetectedTerminalFileLinkRange | null {
  let end = range.text.length
  while (end > 0 && range.text.charCodeAt(end - 1) > 0x7f) {
    end -= 1
  }
  if (end === range.text.length || !/[A-Za-z0-9]/.test(range.text[end - 1] ?? '')) {
    return null
  }
  return {
    text: range.text.slice(0, end),
    startIndex: range.startIndex,
    endIndex: range.startIndex + end
  }
}

const LEADING_CJK_PROSE_PATTERN =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\u30fb\u30fc\uff00-\uffef]+/u

// Why: CJK prose can also be glued before a path (`在src/a.ts`). Only CJK is cut, so `Übungen/` stays whole.
export function trimLeadingGluedCjkProse(
  range: DetectedTerminalFileLinkRange
): DetectedTerminalFileLinkRange | null {
  const start = LEADING_CJK_PROSE_PATTERN.exec(range.text)?.[0].length ?? 0
  // A separator after the run means it names a folder (`文档/a.md`); cutting there would guess a root path.
  if (start === 0 || !/[A-Za-z0-9._]/.test(range.text[start] ?? '')) {
    return null
  }
  return {
    text: range.text.slice(start),
    startIndex: range.startIndex + start,
    endIndex: range.endIndex
  }
}

export function* detectTerminalFileLinkRanges(
  lineText: string,
  regex: RegExp
): Generator<DetectedTerminalFileLinkRange> {
  for (const match of lineText.matchAll(regex)) {
    const rawStart = match.index ?? 0
    const trimmed = trimTerminalPathBoundaryPunctuation(match[0], rawStart)
    if (trimmed) {
      yield trimmed
    }
  }
}

export function mergeTerminalFileLinkRanges(ranges: [number, number][]): [number, number][] {
  if (ranges.length <= 1) {
    return ranges
  }
  const sorted = ranges.slice().sort((left, right) => left[0] - right[0] || left[1] - right[1])
  const merged: [number, number][] = []
  for (const range of sorted) {
    // oxlint-disable-next-line unicorn/prefer-at -- the phone's terminal WebView (Chrome 74) has no Array#at
    const last: [number, number] | undefined = merged[merged.length - 1]
    if (!last || range[0] > last[1]) {
      merged.push([range[0], range[1]])
      continue
    }
    last[1] = Math.max(last[1], range[1])
  }
  return merged
}

export function terminalFileLinkRangesOverlap(
  range: DetectedTerminalFileLinkRange,
  claimedRanges: readonly [number, number][]
): boolean {
  // Generated lines can contain thousands of file-like tokens; keep overlap lookup logarithmic.
  let low = 0
  let high = claimedRanges.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (claimedRanges[mid][0] < range.endIndex) {
      low = mid + 1
    } else {
      high = mid
    }
  }
  const previous = claimedRanges[low - 1]
  return previous !== undefined && previous[1] > range.startIndex
}

export function toParsedTerminalFileLink(
  range: DetectedTerminalFileLinkRange
): ParsedTerminalFileLink | null {
  const lineHash = splitPathLineHash(range.text)
  const parsed = parseExplicitFileLinkTarget(lineHash?.pathText ?? range.text)
  if (!parsed) {
    return null
  }
  // Why: a line-less fragment (`#L0`, overflow) must not hide a valid `:10` suffix.
  const location = lineHash?.line == null ? parsed : lineHash
  return {
    pathText: parsed.pathText,
    line: location.line,
    column: location.column,
    startIndex: range.startIndex,
    endIndex: range.endIndex,
    displayText: range.text
  }
}
