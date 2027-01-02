import { PROSE_LINE_RANGE_END } from '../../file-links/file-link-location'
import { parseExplicitFileLinkTarget } from '../../file-links/explicit-file-link-target'
import { splitPathLineHash, TERMINAL_LINE_HASH_FRAGMENT } from './terminal-file-url-target'
import type { ParsedTerminalFileLink } from './terminal-links'

// Why: a TUI icon or Crush's inline-code padding (`\u00a0\uFE0E`) leaves a variation selector before a path, which would make `/abs/a.ts` look relative.
const LEADING_TRIM_CHARS = new Set(['(', '[', '{', '"', "'", '\uFE0E', '\uFE0F'])
const TRAILING_TRIM_CHARS = new Set([')', ']', '}', '"', "'", ',', ';', '.', ':'])

export const ROOTED_PATH_START_PATTERN = /^(?:~[\\/]|[\\/]|\.{1,2}[\\/]|[A-Za-z]:[\\/])/

export const LOCAL_PATH_CHAR = String.raw`[\p{L}\p{N}\p{M}._~\-/%+@\\()[\]\u30FB\uFF65\u301C\uFF5E]`
// Why whole-folder shapes: `=`, `{` and `#` end a path elsewhere (`KEY=/a`, `src/{a,b}/c`, `page#/route`), so only
// SvelteKit `[id=integer]`, TanStack `{-$locale}` and language folders (`C#`) keep them.
export const LOCAL_PATH_FOLDER_MARK = String.raw`(?:(?<=[\\/]\[{1,2}\w+)=(?=\w+\]{1,2}[\\/])|(?<=[\\/])\{-\$\w+\}(?=[\\/.])|(?<=[\\/][CFJQ])#(?=[\\/]))`
export const LOCAL_PATH_LOCATION = String.raw`(?::\d+(?::\d+)?(?:${PROSE_LINE_RANGE_END})?)?(?:${TERMINAL_LINE_HASH_FRAGMENT})?`

export const FILENAME_PATTERN =
  /\.[\p{L}\p{N}][\p{L}\p{N}\p{M}_+-]*(?::\d+(?:-\d+(?::\d+)?|:\d+(?:-\d+(?::\d+)?)?)?)?[.,;:!?]*$/u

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

function keepsTrailingCloser(value: string, start: number, closeIndex: number): boolean {
  const close = value[closeIndex]!
  const open = close === ')' ? '(' : close === ']' ? '[' : '{'
  let depth = 0
  for (let index = closeIndex; index >= start; index -= 1) {
    if (value[index] === close) {
      depth += 1
    } else if (value[index] === open && --depth === 0) {
      if (close !== ')') {
        return true
      }
      // Why: MSVC/Nim `path(12)` line suffixes rely on the trailing `)` being trimmed so the line reader sees `(12`.
      for (let inner = index + 1; inner < closeIndex; inner += 1) {
        const char = value[inner]!
        const code = value.charCodeAt(inner)
        if ((code < 48 || code > 57) && char !== ',' && char !== '-' && char !== ' ') {
          return true
        }
      }
      return false
    }
  }
  return false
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
  while (end > start) {
    const char = value[end - 1]!
    if (char === ')' || char === ']' || char === '}') {
      // Why: a balanced closer can belong to a framework route segment (`app/(shop)`, `app/[slug]`), not a prose wrapper.
      if (keepsTrailingCloser(value, start, end - 1)) {
        break
      }
      end -= 1
      continue
    }
    if (!TRAILING_TRIM_CHARS.has(char)) {
      break
    }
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
  if (start === 0 || !/[A-Za-z0-9._$]/.test(range.text[start] ?? '')) {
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

// Why: roots and trailing dots (`/`, `~/`, `C:\`, `../`, `a/../`) resolve even when the text names no folder.
export const NAMED_RELATIVE_FOLDER_PATTERN =
  /^(?!~?[\\/]|[A-Za-z]:)(?:.*[\\/])?\.*[^.\\/][^\\/]*[\\/]$/s

export function toParsedTerminalFileLink(
  range: DetectedTerminalFileLinkRange
): ParsedTerminalFileLink | null {
  const lineHash = splitPathLineHash(range.text)
  const target = lineHash?.pathText ?? range.text
  const parsed = parseExplicitFileLinkTarget(target, {
    allowRelativeDirectoryPath: lineHash?.line == null && NAMED_RELATIVE_FOLDER_PATTERN.test(target)
  })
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
