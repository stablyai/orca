import { parseLineColumn, type LineHashLocation } from '../../file-links/file-link-location'
import { resolveTerminalFileUrlTarget } from './terminal-file-url-target'
import {
  findProseUrlTerminator,
  isArabicSentenceMark,
  isProseUrlTerminator
} from '../../text/prose-url-boundary'
import type { ParsedTerminalFileLink } from './terminal-links'

// Share OSC 8 resolution for plain file URIs missed by HTTP/local-path detectors.

const MAX_FILE_URI_LENGTH = 2048
// Bound file URI candidates before URL parsing/filesystem probes so dumped tokens cannot stall hover.
// Why one slash: Java's File.toURI() (the Nu Html Checker, for one) prints `file:/home/a.html` and `file:/C:/a.html`.
const FILE_URI_TOKEN = /file:\/\/?[^\s"`<>|]{1,2049}/
const FILE_URI_REGEX = new RegExp(`\\b${FILE_URI_TOKEN.source}`, 'gi')
const FILE_URI_DESTINATION_REGEX = new RegExp(`^${FILE_URI_TOKEN.source}$`, 'i')
// A scheme with no path (`file:/`, `file://` in prose) would otherwise resolve to the filesystem root.
const SCHEME_ONLY_FILE_URI_REGEX = /^file:\/*$/i

const TRAILING_PROSE_CHARS = new Set(['.', ',', ';', ':', '!', '?', '>', '"', "'", '`'])
// Accept Unicode punctuation except connector marks (`_`), which can belong to section ids.
const PROSE_TAIL_PUNCTUATION = /[\p{Pd}\p{Ps}\p{Pe}\p{Pi}\p{Pf}\p{Po}]/u

function trimTrailingProse(uriText: string): string {
  let parentheses = 0
  let brackets = 0
  let braces = 0
  for (const char of uriText) {
    parentheses += char === ')' ? 1 : char === '(' ? -1 : 0
    brackets += char === ']' ? 1 : char === '[' ? -1 : 0
    braces += char === '}' ? 1 : char === '{' ? -1 : 0
  }

  let end = uriText.length
  while (end > 0) {
    const char = uriText[end - 1]
    if (TRAILING_PROSE_CHARS.has(char)) {
      end -= 1
      continue
    }
    // Preserve balanced filename parentheses; trim only unmatched prose closers from standard unescaped file URIs.
    if (char === ')' && parentheses > 0) {
      parentheses -= 1
      end -= 1
      continue
    }
    if (char === ']' && brackets > 0) {
      brackets -= 1
      end -= 1
      continue
    }
    if (char === '}' && braces > 0) {
      braces -= 1
      end -= 1
      continue
    }
    break
  }
  return uriText.slice(0, end)
}

// Reject remote hostnames in this platform-free pass; local probes cannot resolve them. OSC handling retains Windows UNC support with its platform context.
function toFileUriLink(uriText: string, startIndex: number): ParsedTerminalFileLink | null {
  if (SCHEME_ONLY_FILE_URI_REGEX.test(uriText)) {
    return null
  }
  let url: URL
  try {
    url = new URL(uriText)
  } catch {
    return null
  }
  const target = resolveTerminalFileUrlTarget(url, { positionAfterQuery: true })
  if (!target) {
    return null
  }
  return {
    pathText: target.filePath,
    line: target.line,
    column: target.column,
    startIndex,
    endIndex: startIndex + uriText.length,
    displayText: uriText
  }
}

export function parseTerminalFileUriDestination(
  uriText: string,
  { allowUnencodedSpaces = false }: { allowUnencodedSpaces?: boolean } = {}
): ParsedTerminalFileLink | null {
  if (uriText.length > MAX_FILE_URI_LENGTH) {
    return null
  }
  // Why: angle-bracket Markdown destinations allow raw spaces; `_` keeps the URI character check.
  const validationText = allowUnencodedSpaces ? uriText.replaceAll(' ', '_') : uriText
  if (!FILE_URI_DESTINATION_REGEX.test(validationText)) {
    return null
  }
  return toFileUriLink(uriText, 0)
}

// Node appends :line:column after the whole module URL. Outside stack frames a fragment can hold a time.
function nodeFramePosition(
  lineText: string,
  link: ParsedTerminalFileLink
): LineHashLocation | null {
  if (!link.displayText.includes('#')) {
    return null
  }
  const match = /:(\d+):(\d+)$/.exec(link.displayText)
  if (!match) {
    return null
  }
  const before = lineText.slice(0, link.startIndex)
  const after = lineText.slice(link.endIndex).trimEnd()
  const isFrame =
    after === ')'
      ? /^\s*at [^(\r\n]+ \($/.test(before)
      : after === '' && /^\s*at (?:async )?$/.test(before)
  return isFrame ? parseLineColumn(match[1], match[2]) : null
}

function isTrailingProseTail(text: string): boolean {
  for (const char of text) {
    if (
      !isProseUrlTerminator(char) &&
      !isArabicSentenceMark(char) &&
      !TRAILING_PROSE_CHARS.has(char) &&
      !PROSE_TAIL_PUNCTUATION.test(char)
    ) {
      return false
    }
  }
  return true
}

/** Reads the line of `a.md#L12，…`, where the mark and the prose after it hide the position. */
function withPositionBeforeProse(
  link: ParsedTerminalFileLink | null,
  acceptsFileAnchor?: (pathText: string) => boolean
): ParsedTerminalFileLink | null {
  const suffixStart = link?.displayText.search(/[?#]/) ?? -1
  if (!link || link.line !== null || suffixStart === -1) {
    return link
  }
  const markOffset = findProseUrlTerminator(link.displayText.slice(suffixStart))
  if (markOffset === -1) {
    return link
  }
  const markIndex = suffixStart + markOffset
  if (
    acceptsFileAnchor?.(link.pathText) &&
    link.displayText.slice(suffixStart, markIndex).includes('#') &&
    !isTrailingProseTail(link.displayText.slice(markIndex))
  ) {
    return link
  }
  const uriText = trimTrailingProse(link.displayText.slice(0, markIndex))
  const positioned = toFileUriLink(uriText, link.startIndex)
  // Keep the whole range: a chat code span links only when a reading covers all of it.
  return positioned && positioned.line !== null
    ? { ...link, line: positioned.line, column: positioned.column }
    : link
}

/** The reading cut before a prose mark, when it names another path than the literal one. */
function readingBeforeMark(
  literal: ParsedTerminalFileLink,
  markIndex: number
): ParsedTerminalFileLink | null {
  const uriText = trimTrailingProse(literal.displayText.slice(0, markIndex))
  const reading = toFileUriLink(uriText, literal.startIndex)
  return reading && reading.pathText !== literal.pathText && !reading.pathText.endsWith('/')
    ? reading
    : null
}

export function isTrailingProseFileUriGuess(displayText: string): boolean {
  const lastIndex = displayText.length - 1
  return (
    lastIndex >= 0 &&
    /^file:\//i.test(displayText) &&
    !/\s/.test(displayText) &&
    isProseUrlTerminator(displayText[lastIndex])
  )
}

export function detectTerminalFileUriLinks(
  lineText: string,
  guesses?: ParsedTerminalFileLink[],
  acceptsFileAnchor?: (pathText: string) => boolean
): ParsedTerminalFileLink[] {
  const links: ParsedTerminalFileLink[] = []
  for (const match of lineText.matchAll(FILE_URI_REGEX)) {
    const startIndex = match.index ?? 0
    if (match[0].length > MAX_FILE_URI_LENGTH) {
      continue
    }
    const trimmed = trimTrailingProse(match[0])
    if (!trimmed) {
      continue
    }
    let link = withPositionBeforeProse(toFileUriLink(trimmed, startIndex), acceptsFileAnchor)
    const firstMark = guesses && link ? findProseUrlTerminator(link.displayText) : -1
    if (guesses && link && firstMark !== -1) {
      const literal = link
      const lastIndex = literal.displayText.length - 1
      // A prose mark can also belong to the filename, so the host check settles which reading exists.
      const beforeLastMark = isProseUrlTerminator(literal.displayText[lastIndex])
        ? readingBeforeMark(literal, lastIndex)
        : null
      if (beforeLastMark) {
        guesses.push(literal)
        link = beforeLastMark
      }
      // Only the first mark is tried, so a name full of them costs one more host check, not one each.
      const beforeFirstMark = firstMark < lastIndex ? readingBeforeMark(literal, firstMark) : null
      if (beforeFirstMark && beforeFirstMark.pathText !== link.pathText) {
        guesses.push(beforeFirstMark)
      }
    }
    if (link) {
      const position = links.length === 0 ? nodeFramePosition(lineText, link) : null
      links.push(position ? { ...link, ...position } : link)
    }
  }
  return links
}
