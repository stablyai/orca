import { parseFileLinkLocation } from '../../file-links/file-link-location'
import {
  FILENAME_PATTERN,
  ROOTED_PATH_START_PATTERN,
  hasPathSeparator,
  terminalFileLinkRangesOverlap,
  toParsedTerminalFileLink,
  trimTerminalPathBoundaryPunctuation,
  type DetectedTerminalFileLinkRange
} from './terminal-file-link-detection-ranges'
import {
  growFullWidthPathRanges,
  readOpenFullWidthBrackets
} from './terminal-full-width-path-candidates'
import type { ParsedTerminalFileLink } from './terminal-links'

// Spaced readings are guesses the host's existence check settles, so no rule predicts where a path ends.
const MAX_SPACED_PATH_WORDS = 10
// Why: the path regex stops at `#&=!`, which spaced folder names (`C# Projects`) may contain.
const PATH_WORD_CONTINUATION_REGEX = /[^\s()[\]{}'",;<>|`]*/y
// A part in parentheses counts before a separator or extension (`(x86)\`, `(1).png`); only folder segments allow `*`/`?` without spaces (`(v*)/`).
const SPACED_PATH_WORD_REGEX =
  / ((?:[^\s()[\]{}'",;<>|`]|\([^()*?\r\n]*\)(?=[\\/]|\.\w)|\([^()\s*?]*[*?][^()\s]*\)(?=[\\/]))+)/y
const PATH_WORD_CHAR_PATTERN = /[^\s()[\]{}'",;<>|`]/
// Common file systems cap a name at 255, so a longer word is no folder and is not worth walking.
const MAX_PATH_NAME_LENGTH = 255
// One word of a folder name, capturing the separator that ends it; never a flag, a glob, a sibling path or `Folder/..`.
const SPACED_FOLDER_WORD_PATTERN = /^(?!-.)[^\\/*?]+([\\/][.:]?)?$/

// Tested on the two characters before a word: line start, a column gap, or a `label: `.
const PRINTED_PATH_START_PATTERN = /^(?:\s*|[^]?[^\S ]|:\s)$/

// Why: a tool prints `My Docs/a.txt` unquoted, so the path regex starts at its second word.
// Every guess costs a host file check, so only the reading from the printed start is offered.
function growLeftSpacedPathRange(
  lineText: string,
  range: DetectedTerminalFileLinkRange
): DetectedTerminalFileLinkRange | null {
  let startIndex = range.startIndex
  for (let words = 0; words <= MAX_SPACED_PATH_WORDS; words += 1) {
    if (PRINTED_PATH_START_PATTERN.test(lineText.slice(Math.max(0, startIndex - 2), startIndex))) {
      return startIndex < range.startIndex
        ? { text: lineText.slice(startIndex, range.endIndex), startIndex, endIndex: range.endIndex }
        : null
    }
    const wordEnd = startIndex - 1
    if (lineText[wordEnd] !== ' ') {
      return null
    }
    const earliestStart = Math.max(0, wordEnd - MAX_PATH_NAME_LENGTH)
    let wordStart = wordEnd
    while (wordStart > earliestStart && PATH_WORD_CHAR_PATTERN.test(lineText[wordStart - 1])) {
      wordStart -= 1
    }
    const word = lineText.slice(wordStart, wordEnd)
    // A sibling file (`a.ts`, `src/a.ts`) or a flag is never part of this path.
    if (
      word === '' ||
      hasPathSeparator(word) ||
      FILENAME_PATTERN.test(word) ||
      word.startsWith('-')
    ) {
      return null
    }
    startIndex = wordStart
  }
  return null
}

/** Rooted: one reading per following word, up to ten; relative: its first folder end and first filename, and one reading from the printed start on its left. `wordEndIndex` ends the path's own word. */
function growSpacedPathRanges(
  lineText: string,
  path: DetectedTerminalFileLinkRange,
  rawEndIndex: number
): { ranges: DetectedTerminalFileLinkRange[]; wordEndIndex: number } {
  PATH_WORD_CONTINUATION_REGEX.lastIndex = rawEndIndex
  const wordEndIndex = rawEndIndex + (PATH_WORD_CONTINUATION_REGEX.exec(lineText)?.[0].length ?? 0)
  const fullWidth = growFullWidthPathRanges(lineText, path, rawEndIndex)
  const fullWidthEndIndex = fullWidth.endIndex
  const growthIndex = Math.max(wordEndIndex, fullWidthEndIndex)
  const continuation = lineText.slice(rawEndIndex, growthIndex)
  const ranges: DetectedTerminalFileLinkRange[] = []
  // Why: a trimmed closer (`(src/a.ts) now`) ends the path, a URL is a different link, and
  // a word that continues the path past unsupported punctuation (`/tmp/$draft/a.md`) is never one link.
  if (
    /[^.]/.test(lineText.slice(path.endIndex, rawEndIndex)) ||
    continuation.includes('://') ||
    (hasPathSeparator(continuation) && fullWidthEndIndex < wordEndIndex)
  ) {
    return { ranges, wordEndIndex }
  }
  const relative = !ROOTED_PATH_START_PATTERN.test(path.text)
  const leftRange = relative ? growLeftSpacedPathRange(lineText, path) : null
  if (leftRange) {
    ranges.push(leftRange)
  }
  // Why: relative paths come in dense lists (`src/a.ts src/b.ts`), so they grow only to their first folder end and filename.
  if (relative && FILENAME_PATTERN.test(path.text + continuation)) {
    return { ranges, wordEndIndex }
  }
  // Why: only growth past a full-width space or a bracketed separator is held to balanced brackets; a plain word (`/tmp/a【b c.md`) never was.
  let expectedClosers: string | null =
    fullWidthEndIndex > wordEndIndex || hasPathSeparator(continuation)
      ? fullWidth.expectedClosers
      : null
  SPACED_PATH_WORD_REGEX.lastIndex = growthIndex
  let match: RegExpExecArray | null
  // Why: `src/ lib/`, `src/a* lib/` and `ls -F` (`bin/a@ lib/`) name several paths, and each guess costs a host file check.
  let mayEndFolder = relative && !/[*?]|[\\/@]$/.test(path.text + continuation)
  for (
    let words = 0;
    words < MAX_SPACED_PATH_WORDS &&
    (match = SPACED_PATH_WORD_REGEX.exec(lineText)) !== null &&
    // Why: `./a.ts ./b.ts` names two paths, and a `scheme://` word starts a URL.
    !ROOTED_PATH_START_PATTERN.test(match[1]) &&
    !match[1].includes('://');
    words += 1
  ) {
    if (expectedClosers !== null) {
      expectedClosers = readOpenFullWidthBrackets(match[1], expectedClosers)
      if (expectedClosers === null) {
        break
      }
      if (expectedClosers) {
        continue
      }
    }
    const filename = FILENAME_PATTERN.test(match[1])
    const folderWord = mayEndFolder ? SPACED_FOLDER_WORD_PATTERN.exec(match[1]) : null
    mayEndFolder = folderWord !== null && !folderWord[1]
    if (relative && !filename && !folderWord?.[1]) {
      continue
    }
    const range = trimTerminalPathBoundaryPunctuation(
      lineText.slice(path.startIndex, SPACED_PATH_WORD_REGEX.lastIndex),
      path.startIndex
    )
    if (range) {
      ranges.push(range)
      if (leftRange) {
        ranges.push({
          text: lineText.slice(leftRange.startIndex, range.endIndex),
          startIndex: leftRange.startIndex,
          endIndex: range.endIndex
        })
      }
    }
    if (relative && filename) {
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
const STRAIGHT_QUOTED_TEXT_REGEX =
  /(?<![\p{L}\p{N}\p{M}_/\\])(?:[bBrRuUfF]{1,2})?(?:"([^"\r\n]*)"|'([^'\r\n]*)')/gu
const CURLY_DOUBLE_QUOTED_TEXT_REGEX = /\u201C([^\u201C\u201D\r\n]*)\u201D/g
// Curly quotes name their opening side, so only `’` needs a check: before a letter it is an apostrophe.
const CURLY_SINGLE_QUOTED_TEXT_REGEX = /\u2018([^\u2018\r\n]*?)\u2019(?![\p{L}\p{N}])/gu

// Node frames wrap an absolute path in parentheses, so punctuation in a folder such as R&D is literal.
const NODE_STACK_FRAME_REGEX =
  /^\s*at [^(\r\n]+ \(((?:\/(?!\/)|[A-Za-z]:[\\/])[^:\r\n]+:\d+:\d+)\)(?=\s*$)/g

// Without a function name V8 omits the parentheses, even around spaces and punctuation.
const ANONYMOUS_NODE_FRAME_REGEX =
  /^[ \t]*at (?:async )?((?:\/(?!\/)|[A-Za-z]:[\\/])[^:\r\n]+:[1-9]\d*:[1-9]\d*)(?=[ \t]*$)/

// GCC and Clang print a literal file name, even when it contains a shell wildcard.
const COMPILER_LOCATION_REGEX =
  /^[ \t]*((?:[A-Za-z]:[\\/])?[^\s:][^:\r\n]*:\d+:\d+)(?=: (?:fatal error|error|warning|note):(?: |$))/

// grep -n prints the match immediately after path:line: or path:line:column:.
const GREP_LOCATION_REGEX = /^((?:[A-Za-z]:[\\/])?[^\s:][^:\r\n]*:\d+(?::\d+)?)(?=:)/

type QuotedPathRange = DetectedTerminalFileLinkRange & { parsed?: ParsedTerminalFileLink }

export function readLineStartLocation(
  lineText: string,
  original = lineText
): QuotedPathRange | null {
  if (!lineText.includes(':')) {
    return null
  }
  // V8 writes literal paths, including Markdown-shaped names and a space after the root slash.
  const frame = original.includes('at ') ? ANONYMOUS_NODE_FRAME_REGEX.exec(original) : null
  if (frame) {
    const text = frame[1]
    const target = parseFileLinkLocation(text)
    if (
      !target ||
      /[\\/]$/.test(target.pathText) ||
      text.includes('://') ||
      /^\/\s+$/.test(target.pathText)
    ) {
      return null
    }
    const endIndex = frame[0].length
    const span = { startIndex: endIndex - text.length, endIndex }
    return { text, ...span, parsed: { ...span, ...target, displayText: text } }
  }
  const diagnostic = lineText.includes(': ') ? COMPILER_LOCATION_REGEX.exec(lineText) : null
  const match = diagnostic ?? (lineText.includes(' ') ? GREP_LOCATION_REGEX.exec(lineText) : null)
  if (!match) {
    return null
  }
  const text = match[1]
  if (
    text.includes('://') ||
    (!diagnostic && !text.includes(' ')) ||
    (!hasPathSeparator(text) && !FILENAME_PATTERN.test(text))
  ) {
    return null
  }
  const endIndex = match[0].length
  return { text, startIndex: endIndex - text.length, endIndex }
}

// Why: plain quoted paths already read as links, unlike shell-quoted names from ls (`"it's.md"`, `'a!b.md'`); globs and markup (`"src/*.ts"`, `"</div>"`) would only cost a file check.
const QUOTED_WORD_WITHOUT_GUESS_REGEX = /^(?:[\p{L}\p{N}\p{M}._/+@%$-]+|(?=\S*[*?<>])\S+)$/u

function isQuotedPathGuess(text: string): boolean {
  return !(
    text.includes('://') ||
    QUOTED_WORD_WITHOUT_GUESS_REGEX.test(text) ||
    (!hasPathSeparator(text) && !FILENAME_PATTERN.test(text))
  )
}

// GNU ls joins an apostrophe as `'it'\''s & co.md'`; a trailing `$'` continues the name past what this reads.
const SHELL_ESCAPED_QUOTED_REGEX =
  /(?<![\p{L}\p{N}\p{M}_/\\])'([^'\r\n]*'(?:\\''[^'\r\n]*')+)(\$')?/gu

function detectShellEscapedQuotedRanges(lineText: string): DetectedTerminalFileLinkRange[] {
  if (!lineText.includes("\\'")) {
    return []
  }
  return [...lineText.matchAll(SHELL_ESCAPED_QUOTED_REGEX)].flatMap((match) => {
    const quoted = match[1].slice(0, -1)
    const text = quoted.split("'\\''").join("'")
    // The name itself may end in an apostrophe, which the filename pattern does not expect.
    if (match[2] || !isQuotedPathGuess(text.replace(/(?<!')'+$/, ''))) {
      return []
    }
    const startIndex = match.index + 1
    return [{ text, startIndex, endIndex: startIndex + quoted.length }]
  })
}

/** Quoted path text (`'my dir/a.txt'`, `"it's.md"`): the quotes mark where the path starts, which growth alone cannot see. */
export function detectQuotedSpacedPathRanges(
  lineText: string,
  original = lineText
): QuotedPathRange[] {
  const ranges: QuotedPathRange[] = []
  const patterns: RegExp[] = []
  if (lineText.includes('"') || lineText.includes("'")) {
    ranges.push(...detectShellEscapedQuotedRanges(lineText))
    patterns.push(STRAIGHT_QUOTED_TEXT_REGEX)
  }
  if (lineText.includes('\u201C')) {
    patterns.push(CURLY_DOUBLE_QUOTED_TEXT_REGEX)
  }
  if (lineText.includes('\u2018')) {
    patterns.push(CURLY_SINGLE_QUOTED_TEXT_REGEX)
  }
  if (lineText.includes('at ')) {
    patterns.push(NODE_STACK_FRAME_REGEX)
  }
  const location = readLineStartLocation(lineText, original)
  if (location) {
    ranges.push(location)
  }
  // Separate passes, so quoted prose (`“Can't open 'my dir/a.txt'”`, `“Can’t open ‘my dir/a.txt’”`) never hides a quoted path inside it.
  for (const pattern of patterns) {
    for (const match of lineText.matchAll(pattern)) {
      const text = match[1] ?? match[2]
      if (pattern !== NODE_STACK_FRAME_REGEX && !isQuotedPathGuess(text)) {
        continue
      }
      const endIndex = (match.index ?? 0) + match[0].length - 1
      ranges.push({ text, startIndex: endIndex - text.length, endIndex })
    }
  }
  return ranges
}

type QuotedPathReading = Pick<DetectedTerminalFileLinkRange, 'startIndex' | 'endIndex'>

/** Local quoted path guesses whose span no existing reading already covers. */
export function quotedPathLinks(
  ranges: readonly QuotedPathRange[],
  remoteRanges: readonly [number, number][],
  readings: {
    claimingLinks: readonly QuotedPathReading[]
    spacedPaths: readonly QuotedPathReading[]
    links: readonly QuotedPathReading[]
    guesses: readonly QuotedPathReading[]
  }
): ParsedTerminalFileLink[] {
  const read = new Set(
    [
      ...readings.claimingLinks,
      ...readings.spacedPaths,
      ...readings.links,
      ...readings.guesses
    ].map((link) => `${link.startIndex}:${link.endIndex}`)
  )
  return ranges.flatMap((range) =>
    read.has(`${range.startIndex}:${range.endIndex}`) ||
    terminalFileLinkRangesOverlap(range, remoteRanges)
      ? []
      : (range.parsed ?? toParsedTerminalFileLink(range) ?? [])
  )
}
