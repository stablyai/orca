import {
  LOCAL_PATH_CHAR,
  LOCAL_PATH_LOCATION,
  readParenthesizedTerminalPathRange,
  trimTerminalPathBoundaryPunctuation,
  type DetectedTerminalFileLinkRange
} from './terminal-file-link-detection-ranges'

// Why: `$` is shell text more often than a name, so a path through one (`src/routes/$postId.tsx`) is only a guess.
const DOLLAR_NAME_CONTINUATION_REGEX = new RegExp(
  String.raw`\$(?:\$|${LOCAL_PATH_CHAR})*${LOCAL_PATH_LOCATION}`,
  'uy'
)

const FIRST_NAME_CHAR = /[$\p{L}\p{N}\p{M}._-]/u

/** Where the path's first name starts when it holds a `$` (`$routes/a.ts`, `foo$bar/a.ts`), else `matchStart`. */
function readDollarNameStart(lineText: string, matchStart: number): number {
  if (lineText[matchStart - 1] !== '$') {
    return matchStart
  }
  let start = matchStart
  while (start > 0) {
    // Step over a whole surrogate pair, so a letter outside the BMP (`𐐀`) is read as one character.
    const step = start > 1 && /[\uDC00-\uDFFF]/.test(lineText[start - 1]) ? 2 : 1
    if (!FIRST_NAME_CHAR.test(lineText.slice(start - step, start))) {
      break
    }
    start -= step
  }
  // After a separator the name belongs to a longer path or URL that was already read.
  return /[\\/]/.test(lineText[start - 1] ?? '') ? matchStart : start
}

/** Readings of the path matched at `matchStart` through the `$` names around it, and where their text ends untrimmed. */
export function readDollarNameRanges(
  lineText: string,
  matchStart: number,
  matchEnd: number
): { range: DetectedTerminalFileLinkRange; rawEndIndex: number }[] {
  const start = readDollarNameStart(lineText, matchStart)
  DOLLAR_NAME_CONTINUATION_REGEX.lastIndex = matchEnd
  const continuation = DOLLAR_NAME_CONTINUATION_REGEX.exec(lineText)?.[0] ?? ''
  if (!continuation && start === matchStart) {
    return []
  }
  const rawEndIndex = matchEnd + continuation.length
  const text = lineText.slice(start, rawEndIndex)
  const whole = trimTerminalPathBoundaryPunctuation(text, start)
  const wrapped = readParenthesizedTerminalPathRange(text, start)
  // A closer may end a wrapper or be part of the name; the host settles which.
  return [whole, wrapped?.endIndex === whole?.endIndex ? null : wrapped].flatMap((range) =>
    range ? [{ range, rawEndIndex }] : []
  )
}
