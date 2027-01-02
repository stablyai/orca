import {
  buildContextualLocaleLowercaseIndex,
  buildLocaleLowercaseIndex,
  type FindFoldMode
} from '../locale-lowercase-index'
import { isClipboardTextByteLengthOverLimit } from '../clipboard/clipboard-text'

const TEXT_SEARCH_QUERY_MAX_BYTES = 2 * 1024

export function isTextSearchQueryTooLarge(
  query: string,
  maxBytes = TEXT_SEARCH_QUERY_MAX_BYTES
): boolean {
  return isClipboardTextByteLengthOverLimit(query, maxBytes)
}

export type TextMatchOptions = {
  matchCase?: boolean
  wholeWord?: boolean
  foldSearchVariants?: FindFoldMode
  /** Off by default: Chat Find highlights must match counts from older hosts that do not fold it. */
  foldFinalSigma?: boolean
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

  const ranges = options.matchCase
    ? findCaseSensitiveMatchRanges(text, query)
    : findCaseInsensitiveMatchRanges(text, query, options)

  if (!options.wholeWord) {
    return ranges
  }
  return ranges.filter((range) => isWholeWordMatch(text, range.start, range.end))
}

function findCaseSensitiveMatchRanges(
  text: string,
  query: string
): { start: number; end: number }[] {
  const matches: { start: number; end: number }[] = []
  let searchStart = 0

  while (searchStart <= text.length - query.length) {
    const matchStart = text.indexOf(query, searchStart)
    if (matchStart === -1) {
      break
    }
    matches.push({ start: matchStart, end: matchStart + query.length })
    searchStart = matchStart + query.length
  }

  return matches
}

function findCaseInsensitiveMatchRanges(
  text: string,
  query: string,
  { foldSearchVariants, foldFinalSigma }: TextMatchOptions
): { start: number; end: number }[] {
  // Preview searches many short nodes where the existing ASCII check is cheaper.
  // Folding final sigma makes whole-string casing equivalent. A lone surrogate can match half a pair.
  const normalizedText =
    foldFinalSigma &&
    text.length >= 1024 &&
    foldSearchVariants === undefined &&
    !/\p{Surrogate}/u.test(query)
      ? buildContextualLocaleLowercaseIndex(text)
      : buildLocaleLowercaseIndex(text, true, foldSearchVariants)
  const foldSigma = (value: string): string =>
    foldFinalSigma ? value.replaceAll('\u03c2', '\u03c3') : value
  const haystack = foldSigma(normalizedText.text)
  const normalizedQuery = foldSigma(
    buildLocaleLowercaseIndex(query, false, foldSearchVariants).text
  )
  const matches: { start: number; end: number }[] = []
  let searchStart = 0

  while (searchStart <= haystack.length - normalizedQuery.length) {
    const matchStart = haystack.indexOf(normalizedQuery, searchStart)
    if (matchStart === -1) {
      break
    }

    const matchEnd = matchStart + normalizedQuery.length
    matches.push({
      start: normalizedText.originalStartByNormalizedOffset?.[matchStart] ?? matchStart,
      end: normalizedText.originalEndByNormalizedOffset?.[matchEnd - 1] ?? matchEnd
    })
    // Advance at least one even if future locale normalization yields an empty query.
    searchStart = matchEnd + (normalizedQuery.length === 0 ? 1 : 0)
  }

  return matches
}

// Combining marks stay attached to their letters when checking whole-word boundaries.
const WORD_CHARACTER = /[\p{L}\p{M}\p{N}_]/u
const COMBINING_MARK = /\p{M}/u
const ENCLOSING_MARK = /\p{Me}/u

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
function isWordGraphemeBefore(text: string, index: number): boolean {
  let offset = index
  let codePoint = codePointBefore(text, offset)
  while (codePoint !== undefined && COMBINING_MARK.test(codePoint)) {
    if (ENCLOSING_MARK.test(codePoint)) {
      return false
    }
    offset -= codePoint.length
    codePoint = codePointBefore(text, offset)
  }
  return isWordCharacter(codePoint)
}

function isWholeWordMatch(text: string, start: number, end: number): boolean {
  if (isWordGraphemeBefore(text, start)) {
    return false
  }
  const next = codePointAt(text, end)
  // A digit keycap is a symbol on either side of a word. Its emoji selector is optional.
  return !isWordCharacter(next) || /^[0-9]\uFE0F?\u20E3/u.test(text.slice(end, end + 3))
}
