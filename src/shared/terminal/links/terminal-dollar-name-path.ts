import {
  hasPathSeparator,
  LOCAL_PATH_LOCATION,
  trimTerminalPathBoundaryPunctuation,
  type DetectedTerminalFileLinkRange
} from './terminal-file-link-detection-ranges'

// Why: `$` is shell text more often than a name, so a path through one (`src/routes/$postId.tsx`) is only a guess.
// Scan runs without wrapper brackets so unbalanced `)`/`]` stops immediately in O(N) time.
const DOLLAR_NON_WRAPPER_RUN = /[\p{L}\p{N}\p{M}._~\-/%+@\\$\u30FB\uFF65\u301C\uFF5E]+/uy
const DOLLAR_LOCATION_SUFFIX = new RegExp(LOCAL_PATH_LOCATION, 'uy')
const FIRST_NAME_CHAR = /^[$\p{L}\p{N}\p{M}._-]$/u

/** Where the path's first name starts when it holds a `$` (`$routes/a.ts`, `foo$bar/a.ts`), else `matchStart`. */
function readDollarNameStart(lineText: string, matchStart: number): number {
  let start = matchStart
  while (start > 0) {
    // Step over a valid surrogate pair, so a non-BMP letter (`𐐀`) is read as one character without swallowing a lone surrogate.
    const step = (lineText.codePointAt(start - 2) ?? 0) > 0xffff ? 2 : 1
    if (!FIRST_NAME_CHAR.test(lineText.slice(start - step, start))) {
      break
    }
    start -= step
  }
  // After a separator the name belongs to a longer path or URL that was already read.
  return /[\\/]/.test(lineText[start - 1] ?? '') ? matchStart : start
}

/** Open `()` and `[]` depths after `text`, or the index where `text` first hits an unmatched closing bracket. */
function measureWrapperDepths(
  text: string
): { paren: number; bracket: number; unmatchedIndex: null } | { unmatchedIndex: number } {
  let paren = 0
  let bracket = 0
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (char === '(') {
      paren++
    } else if (char === ')') {
      if (paren === 0) {
        return { unmatchedIndex: index }
      }
      paren--
    } else if (char === '[') {
      bracket++
    } else if (char === ']') {
      if (bracket === 0) {
        return { unmatchedIndex: index }
      }
      bracket--
    }
  }
  return { paren, bracket, unmatchedIndex: null }
}

/** End index of a `$` continuation from `matchEnd`, stopping at the first unmatched `)` or `]`. */
function readDollarContinuationEnd(
  lineText: string,
  matchEnd: number,
  initialParenDepth: number,
  initialBracketDepth: number
): number {
  let cursor = matchEnd
  let parenDepth = initialParenDepth
  let bracketDepth = initialBracketDepth
  while (cursor < lineText.length) {
    DOLLAR_NON_WRAPPER_RUN.lastIndex = cursor
    if (DOLLAR_NON_WRAPPER_RUN.test(lineText)) {
      cursor = DOLLAR_NON_WRAPPER_RUN.lastIndex
      continue
    }
    const char = lineText[cursor]
    if (char === '(') {
      parenDepth++
      cursor++
    } else if (char === ')') {
      if (parenDepth === 0) {
        break
      }
      parenDepth--
      cursor++
    } else if (char === '[') {
      bracketDepth++
      cursor++
    } else if (char === ']') {
      if (bracketDepth === 0) {
        break
      }
      bracketDepth--
      cursor++
    } else {
      break
    }
  }
  if (cursor === matchEnd) {
    return matchEnd
  }
  DOLLAR_LOCATION_SUFFIX.lastIndex = cursor
  return DOLLAR_LOCATION_SUFFIX.test(lineText) ? DOLLAR_LOCATION_SUFFIX.lastIndex : cursor
}

/** Readings of the path matched at `matchStart` through the `$` names around it, and where their text ends untrimmed. */
export function readDollarNameRanges(
  lineText: string,
  matchStart: number,
  matchEnd: number,
  matchText: string
): { range: DetectedTerminalFileLinkRange; rawEndIndex: number }[] {
  const hasLeadingDollar = lineText[matchStart - 1] === '$'
  const hasTrailingDollar = lineText[matchEnd] === '$'
  if (!hasLeadingDollar && !hasTrailingDollar) {
    return []
  }
  const wrapper = measureWrapperDepths(matchText)
  if (!hasLeadingDollar && wrapper.unmatchedIndex !== null) {
    return []
  }
  const start = hasLeadingDollar ? readDollarNameStart(lineText, matchStart) : matchStart
  const rawEndIndex =
    wrapper.unmatchedIndex !== null
      ? matchStart + wrapper.unmatchedIndex
      : hasTrailingDollar
        ? readDollarContinuationEnd(lineText, matchEnd, wrapper.paren, wrapper.bracket)
        : matchEnd
  if (rawEndIndex <= matchEnd && start === matchStart) {
    return []
  }
  const whole = trimTerminalPathBoundaryPunctuation(lineText.slice(start, rawEndIndex), start)
  const ranges: { range: DetectedTerminalFileLinkRange; rawEndIndex: number }[] = []
  // Why: a bare trailing `$` after a path (`user@host:~/proj$`, `user@host:/$`) is a shell prompt, not a `$name` segment.
  const isBareTrailingDollar =
    whole !== null && start === matchStart && /^\$+$/.test(lineText.slice(matchEnd, whole.endIndex))
  if (whole && whole.text.includes('$') && !isBareTrailingDollar) {
    ranges.push({ range: whole, rawEndIndex })
  }
  // Why: `pkg/func($routes/$id.tsx)` opens `(` before `$`; keep the inner path alongside the whole reading.
  const endsWithGluedOpener =
    rawEndIndex > matchEnd &&
    (matchText.endsWith('(') || matchText.endsWith('[')) &&
    !/[\\/]/.test(matchText.slice(-2, -1))
  if (endsWithGluedOpener) {
    const innerEnd = readDollarContinuationEnd(lineText, matchEnd, 0, 0)
    const inner = trimTerminalPathBoundaryPunctuation(lineText.slice(matchEnd, innerEnd), matchEnd)
    if (inner && hasPathSeparator(inner.text) && inner.text.includes('$')) {
      ranges.push({ range: inner, rawEndIndex: innerEnd })
    }
  }
  return ranges
}
