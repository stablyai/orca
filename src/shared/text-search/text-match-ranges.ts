import { buildLocaleLowercaseIndex, buildSearchFoldIndex } from '../locale-lowercase-index'
import { isClipboardTextByteLengthOverLimit } from '../clipboard/clipboard-text'

export const TEXT_SEARCH_QUERY_MAX_BYTES = 2 * 1024

export function isTextSearchQueryTooLarge(
  query: string,
  maxBytes = TEXT_SEARCH_QUERY_MAX_BYTES
): boolean {
  return isClipboardTextByteLengthOverLimit(query, maxBytes)
}

export type TextMatchOptions = {
  matchCase?: boolean
  wholeWord?: boolean
  foldSearchVariants?: boolean
}

export function findTextMatchRanges(
  text: string,
  query: string,
  options: TextMatchOptions = {}
): { start: number; end: number }[] {
  if (!query) {
    return []
  }
  if (isTextSearchQueryTooLarge(query)) {
    return []
  }

  const wholeWord = options.wholeWord === true
  return options.matchCase
    ? findCaseSensitiveMatchRanges(text, query, wholeWord)
    : findCaseInsensitiveMatchRanges(text, query, options.foldSearchVariants, wholeWord)
}

function findCaseSensitiveMatchRanges(
  text: string,
  query: string,
  wholeWord: boolean
): { start: number; end: number }[] {
  const matches: { start: number; end: number }[] = []
  const hasWordGraphemeBefore = wholeWord ? createWordGraphemeBeforeChecker(text) : null
  let searchStart = 0

  while (searchStart <= text.length - query.length) {
    const matchStart = text.indexOf(query, searchStart)
    if (matchStart === -1) {
      break
    }
    const matchEnd = matchStart + query.length
    if (!hasWordGraphemeBefore) {
      matches.push({ start: matchStart, end: matchEnd })
      searchStart = matchEnd
      continue
    }
    const wordBefore = hasWordGraphemeBefore(matchStart)
    if (!wordBefore && !isWordCharacter(codePointAt(text, matchEnd))) {
      matches.push({ start: matchStart, end: matchEnd })
      searchStart = matchEnd
    } else {
      searchStart = nextWholeWordSearchStart(text, matchStart, wordBefore)
    }
  }

  return matches
}

function findCaseInsensitiveMatchRanges(
  text: string,
  query: string,
  foldSearchVariants: boolean | undefined,
  wholeWord: boolean
): { start: number; end: number }[] {
  const buildIndex = foldSearchVariants ? buildSearchFoldIndex : buildLocaleLowercaseIndex
  const normalizedText = buildIndex(text)
  const normalizedQuery = buildIndex(query, false).text
  const matches: { start: number; end: number }[] = []
  const hasWordGraphemeBefore = wholeWord ? createWordGraphemeBeforeChecker(text) : null
  let searchStart = 0

  while (searchStart <= normalizedText.text.length - normalizedQuery.length) {
    const matchStart = normalizedText.text.indexOf(normalizedQuery, searchStart)
    if (matchStart === -1) {
      break
    }

    const matchEnd = matchStart + normalizedQuery.length
    const start = normalizedText.originalStartByNormalizedOffset?.[matchStart] ?? matchStart
    const end = normalizedText.originalEndByNormalizedOffset?.[matchEnd - 1] ?? matchEnd
    if (!hasWordGraphemeBefore) {
      matches.push({ start, end })
      // Advance at least one even if future locale normalization yields an empty query.
      searchStart = matchEnd + (normalizedQuery.length === 0 ? 1 : 0)
      continue
    }
    const wordBefore = hasWordGraphemeBefore(start)
    if (!wordBefore && !isWordCharacter(codePointAt(text, end))) {
      matches.push({ start, end })
      // Advance at least one even if future locale normalization yields an empty query.
      searchStart = matchEnd + (normalizedQuery.length === 0 ? 1 : 0)
    } else {
      searchStart = nextWholeWordSearchStart(normalizedText.text, matchStart, wordBefore)
    }
  }

  return matches
}

// Combining marks stay attached to their letters when checking whole-word boundaries.
const WORD_CHARACTER = /[\p{L}\p{M}\p{N}_]/u
const BASE_WORD_CHARACTER = /[\p{L}\p{N}_]/u
const COMBINING_MARK = /\p{M}/u
const NON_ENCLOSING_COMBINING_MARK = /[\p{Mn}\p{Mc}]/u
const ENCLOSING_MARK = /\p{Me}/u

// No whole-word match can start inside a word grapheme run; skip it so retries stay linear.
function nextWholeWordSearchStart(text: string, rejectedStart: number, inWordRun: boolean): number {
  let cursor = rejectedStart
  let afterWord = inWordRun
  while (cursor < text.length) {
    const char = codePointAt(text, cursor)
    if (!char) {
      break
    }
    if (BASE_WORD_CHARACTER.test(char)) {
      afterWord = true
      cursor += char.length
    } else if (afterWord && NON_ENCLOSING_COMBINING_MARK.test(char)) {
      cursor += char.length
    } else {
      break
    }
  }
  return Math.max(rejectedStart + 1, cursor)
}

function isWordCharacter(char: string | undefined): boolean {
  return char !== undefined && WORD_CHARACTER.test(char)
}

function codePointBefore(text: string, index: number): string | undefined {
  if (index <= 0) {
    return undefined
  }

  const previousCodeUnit = text.charCodeAt(index - 1)
  if (
    previousCodeUnit >= 0xdc00 &&
    previousCodeUnit <= 0xdfff &&
    index > 1 &&
    text.charCodeAt(index - 2) >= 0xd800 &&
    text.charCodeAt(index - 2) <= 0xdbff
  ) {
    return text.slice(index - 2, index)
  }

  return text[index - 1]
}

function codePointAt(text: string, index: number): string | undefined {
  const codePoint = text.codePointAt(index)
  return codePoint === undefined ? undefined : String.fromCodePoint(codePoint)
}

// A leading mark belongs to the preceding base (emoji+VS16 stays a boundary); enclosing marks make a symbol (keycaps).
// Non-decreasing queries stop at the previous offset so mark runs are never rescanned.
function createWordGraphemeBeforeChecker(text: string): (index: number) => boolean {
  let lastIndex = -1
  let lastResult = false

  return (index: number): boolean => {
    if (index === lastIndex) {
      return lastResult
    }
    let offset = index
    let codePoint = codePointBefore(text, offset)
    let result: boolean | undefined
    while (codePoint !== undefined && COMBINING_MARK.test(codePoint)) {
      if (ENCLOSING_MARK.test(codePoint)) {
        result = false
        break
      }
      offset -= codePoint.length
      if (offset === lastIndex) {
        result = lastResult
        break
      }
      codePoint = codePointBefore(text, offset)
    }
    const resolved = result ?? isWordCharacter(codePoint)
    lastIndex = index
    lastResult = resolved
    return resolved
  }
}
