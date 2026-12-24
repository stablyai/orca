import {
  ROOTED_PATH_START_PATTERN,
  hasPathSeparator,
  trimTerminalPathBoundaryPunctuation,
  type DetectedTerminalFileLinkRange
} from './terminal-file-link-detection-ranges'

// Spaced readings are guesses the host's existence check settles, so no rule predicts where a path ends.
const MAX_SPACED_PATH_WORDS = 10
// Why: the path regex stops at `#&=!`, which spaced folder names (`C# Projects`) may contain.
const PATH_WORD_CONTINUATION_REGEX = /[^\s()[\]{}'",;<>|`]*/y
// A parenthesized folder is part of the word only when its closing paren is followed by a separator.
const SPACED_PATH_WORD_REGEX = / ((?:[^\s()[\]{}'",;<>|`]|\([^()\s]*\)[\\/])+)/y
const PATH_WORD_CHAR_PATTERN = /[^\s()[\]{}'",;<>|`]/
// Common file systems cap a name at 255, so a longer word is no folder and is not worth walking.
const MAX_PATH_NAME_LENGTH = 255
const FILENAME_PATTERN = /\.[\p{L}\p{N}][\p{L}\p{N}\p{M}_+-]*(?::\d+)?(?::\d+)?[.,;:!?]*$/u

// Why: a tool prints `My Docs/a.txt` unquoted, so the path regex starts at its second word.
// Stops at a sibling file (`a.ts`, `src/a.ts`), a flag, or an `error:` label.
function growLeftSpacedPathRanges(
  lineText: string,
  range: DetectedTerminalFileLinkRange
): DetectedTerminalFileLinkRange[] {
  const ranges: DetectedTerminalFileLinkRange[] = []
  let startIndex = range.startIndex
  for (let words = 0; words < MAX_SPACED_PATH_WORDS; words += 1) {
    const wordEnd = startIndex - 1
    if (lineText[wordEnd] !== ' ') {
      break
    }
    const earliestStart = Math.max(0, wordEnd - MAX_PATH_NAME_LENGTH)
    let wordStart = wordEnd
    while (wordStart > earliestStart && PATH_WORD_CHAR_PATTERN.test(lineText[wordStart - 1])) {
      wordStart -= 1
    }
    const word = lineText.slice(wordStart, wordEnd)
    if (
      word === '' ||
      hasPathSeparator(word) ||
      FILENAME_PATTERN.test(word) ||
      word.startsWith('-') ||
      word.endsWith(':') ||
      (wordStart > 0 && !/\s/.test(lineText[wordStart - 1]))
    ) {
      break
    }
    startIndex = wordStart
    ranges.push({
      text: lineText.slice(startIndex, range.endIndex),
      startIndex,
      endIndex: range.endIndex
    })
  }
  return ranges
}

/** Rooted: one reading per following word, up to ten; relative: its first filename, and up to ten words back. `wordEndIndex` ends the path's own word. */
export function growSpacedPathRanges(
  lineText: string,
  path: DetectedTerminalFileLinkRange,
  rawEndIndex: number
): { ranges: DetectedTerminalFileLinkRange[]; wordEndIndex: number } {
  PATH_WORD_CONTINUATION_REGEX.lastIndex = rawEndIndex
  const continuation = PATH_WORD_CONTINUATION_REGEX.exec(lineText)?.[0] ?? ''
  const wordEndIndex = rawEndIndex + continuation.length
  const ranges: DetectedTerminalFileLinkRange[] = []
  // Why: a trimmed closer (`(src/a.ts) now`) ends the path, a URL is a different link, and
  // a word that continues the path past unsupported punctuation (`/tmp/$draft/a.md`) is never one link.
  if (
    /[^.]/.test(lineText.slice(path.endIndex, rawEndIndex)) ||
    continuation.includes('://') ||
    hasPathSeparator(continuation)
  ) {
    return { ranges, wordEndIndex }
  }
  const relative = !ROOTED_PATH_START_PATTERN.test(path.text)
  if (relative) {
    ranges.push(...growLeftSpacedPathRanges(lineText, path))
  }
  // Why: relative paths come in dense lists (`src/a.ts src/b.ts`), so they grow only to their first filename.
  if (relative && FILENAME_PATTERN.test(path.text + continuation)) {
    return { ranges, wordEndIndex }
  }
  SPACED_PATH_WORD_REGEX.lastIndex = wordEndIndex
  let match: RegExpExecArray | null
  for (
    let words = 0;
    words < MAX_SPACED_PATH_WORDS &&
    (match = SPACED_PATH_WORD_REGEX.exec(lineText)) !== null &&
    // Why: `./a.ts ./b.ts` names two paths, and a `scheme://` word starts a URL.
    !ROOTED_PATH_START_PATTERN.test(match[1]) &&
    !match[1].includes('://');
    words += 1
  ) {
    const filename = FILENAME_PATTERN.test(match[1])
    if (relative && !filename) {
      continue
    }
    const range = trimTerminalPathBoundaryPunctuation(
      lineText.slice(path.startIndex, SPACED_PATH_WORD_REGEX.lastIndex),
      path.startIndex
    )
    if (range) {
      ranges.push(range)
      if (relative) {
        ranges.push(...growLeftSpacedPathRanges(lineText, range))
      }
    }
    if (relative) {
      break
    }
  }
  return { ranges, wordEndIndex }
}

export type SpacedPathGrowthStart = {
  range: DetectedTerminalFileLinkRange
  rawEndIndex: number
}

/** Grows each start without repeating growth for a `$` reading that shares the same start and word end. */
export function growSpacedPathStartRanges(
  lineText: string,
  starts: readonly SpacedPathGrowthStart[]
): { ranges: DetectedTerminalFileLinkRange[]; wordEndIndex: number } {
  const ranges: DetectedTerminalFileLinkRange[] = []
  let wordEndIndex = 0
  const grownByStart: { startIndex: number; wordEndIndex: number }[] = []
  for (const start of starts) {
    if (
      grownByStart.some(
        (seen) =>
          seen.startIndex === start.range.startIndex && seen.wordEndIndex >= start.rawEndIndex
      )
    ) {
      continue
    }
    const grown = growSpacedPathRanges(lineText, start.range, start.rawEndIndex)
    wordEndIndex = Math.max(wordEndIndex, grown.wordEndIndex)
    if (grown.ranges.length > 0) {
      grownByStart.push({ startIndex: start.range.startIndex, wordEndIndex: grown.wordEndIndex })
    }
    ranges.push(...grown.ranges)
  }
  return { ranges, wordEndIndex }
}

// Why: a quote opens only at a token start (not after a path separator) or after a Python string prefix (`b'`, `rb"`), so prose apostrophes (`don't`) and `other/'my dir/a.txt'` never do.
const QUOTED_TEXT_REGEX =
  /(?<![\p{L}\p{N}\p{M}_/\\])(?:[bBrRuUfF]{1,2})?(?:"([^"\r\n]*)"|'([^'\r\n]*)')/gu

/** Quoted text with a space (`'my dir/a.txt'` from ls, Node, Python): the quotes mark where a spaced path starts, which growth alone cannot see. */
export function detectQuotedSpacedPathRanges(lineText: string): DetectedTerminalFileLinkRange[] {
  const ranges: DetectedTerminalFileLinkRange[] = []
  if (!lineText.includes('"') && !lineText.includes("'")) {
    return ranges
  }
  for (const match of lineText.matchAll(QUOTED_TEXT_REGEX)) {
    const text = match[1] ?? match[2]
    if (
      !/\s/.test(text) ||
      text.includes('://') ||
      (!hasPathSeparator(text) && !FILENAME_PATTERN.test(text))
    ) {
      continue
    }
    const endIndex = (match.index ?? 0) + match[0].length - 1
    ranges.push({ text, startIndex: endIndex - text.length, endIndex })
  }
  return ranges
}
