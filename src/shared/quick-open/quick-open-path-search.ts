import {
  filenameContainsSeparatorVariant,
  matchQuickOpenSeparatorAlternatives,
  separatorEquivalentPrefixEnd
} from './quick-open-separator-match'
import { isClipboardTextByteLengthOverLimit } from '../clipboard/clipboard-text'
import {
  asciiIdentifierBoundaries,
  unicodeIdentifierBoundaries
} from './quick-open-identifier-boundaries'
import {
  finalizeResults,
  retainTopResult,
  type QuickOpenRankedResult,
  type QuickOpenSearchResult
} from './quick-open-result-heap'

export const QUICK_OPEN_RESULT_LIMIT = 50
export const QUICK_OPEN_QUERY_MAX_BYTES = 2 * 1024
export const QUICK_OPEN_REMOTE_QUERY_MAX_CODE_UNITS = 256
export const QUICK_OPEN_SEARCH_VERSION = 3

export type QuickOpenIndexedFile = {
  path: string
  lowerPath: string
  lowerFilename: string
  inputIndex: number
}

export function prepareQuickOpenFiles(files: readonly string[]): QuickOpenIndexedFile[] {
  return files.map((path, inputIndex) => prepareFile(path, inputIndex))
}

const identifierBoundaries = new WeakMap<QuickOpenIndexedFile, ReadonlySet<number>>()

const preparedQuickOpenFiles = new WeakMap<readonly string[], QuickOpenIndexedFile[]>()

export function getPreparedQuickOpenFiles(
  files: readonly string[]
): readonly QuickOpenIndexedFile[] {
  const cached = preparedQuickOpenFiles.get(files)
  if (cached) {
    return cached
  }
  const prepared = prepareQuickOpenFiles(files)
  preparedQuickOpenFiles.set(files, prepared)
  return prepared
}

export function isQuickOpenQueryTooLarge(
  query: string,
  maxBytes = QUICK_OPEN_QUERY_MAX_BYTES
): boolean {
  return isClipboardTextByteLengthOverLimit(query, maxBytes)
}

export function isQuickOpenRemoteQueryTooLarge(query: string): boolean {
  return query.length > QUICK_OPEN_REMOTE_QUERY_MAX_CODE_UNITS || isQuickOpenQueryTooLarge(query)
}

// Typing extends a query, and every term match is a greedy prefix walk, so a longer term can only
// match a subset of a shorter term's files. Rescore just those instead of the whole listing.
const lastMatches = new WeakMap<
  readonly QuickOpenIndexedFile[],
  { terms: readonly QuickOpenQueryTerm[]; matches: readonly QuickOpenIndexedFile[] }
>()

export function rankQuickOpenFiles(
  query: string,
  files: readonly QuickOpenIndexedFile[],
  limit = QUICK_OPEN_RESULT_LIMIT
): QuickOpenSearchResult[] {
  return rankQuickOpenFilesWithTotalCount(query, files, limit).results
}

export function rankQuickOpenFilesWithTotalCount(
  query: string,
  files: readonly QuickOpenIndexedFile[],
  limit = QUICK_OPEN_RESULT_LIMIT
): { results: QuickOpenSearchResult[]; totalCount: number } {
  if (limit <= 0 || isQuickOpenQueryTooLarge(query)) {
    return { results: [], totalCount: 0 }
  }

  const normalizedQuery = normalizeQuickOpenQuery(query)
  const previous = lastMatches.get(files)
  const candidates =
    previous && narrowsQuickOpenQuery(previous.terms, normalizedQuery) ? previous.matches : files
  const results: QuickOpenRankedResult[] = []
  const matches: QuickOpenIndexedFile[] = []
  for (const file of candidates) {
    const score = scoreQuickOpenTerms(normalizedQuery, file)
    if (score !== null) {
      matches.push(file)
      // A full heap keeps only better scores; skip building a candidate it would drop.
      if (results.length < limit || score <= results[0].score) {
        retainTopResult(results, { path: file.path, score, inputIndex: file.inputIndex }, limit)
      }
    }
  }
  lastMatches.set(files, { terms: normalizedQuery, matches })
  return { results: finalizeResults(results), totalCount: matches.length }
}

/** True when every earlier term is a prefix of some new term, so new matches are a subset. */
function narrowsQuickOpenQuery(
  previous: readonly QuickOpenQueryTerm[],
  next: readonly QuickOpenQueryTerm[]
): boolean {
  return previous.every(({ text }) => next.some((term) => term.text.startsWith(text)))
}

export class QuickOpenPathRanker {
  private readonly terms: readonly QuickOpenQueryTerm[] | null
  private readonly scanCamelCase: boolean
  private readonly retained: QuickOpenRankedResult[] = []
  private inputIndex = 0
  private matchCount = 0

  constructor(
    query: string,
    private readonly limit: number
  ) {
    this.terms =
      limit <= 0 || isQuickOpenQueryTooLarge(query) ? null : normalizeQuickOpenQuery(query)
    this.scanCamelCase = this.terms?.some((term) => term.withoutSeparators !== undefined) ?? false
  }

  consider(path: string): void {
    const terms = this.terms
    if (!terms) {
      return
    }
    const inputIndex = this.inputIndex++
    const score =
      terms.length === 0
        ? 0
        : scoreQuickOpenTerms(terms, prepareFile(path, inputIndex, this.scanCamelCase))
    if (score === null) {
      return
    }
    this.matchCount++
    retainTopResult(this.retained, { path, score, inputIndex }, this.limit)
  }

  result(): { paths: string[]; totalCount: number } {
    return {
      paths: finalizeResults(this.retained).map((result) => result.path),
      totalCount: this.matchCount
    }
  }
}

type QuickOpenQueryTerm = { text: string; withoutSeparators: string | undefined }

export const NON_ASCII = /[\u0080-\u{10ffff}]/u

// Why: macOS often stores names decomposed (NFD) while keyboards type composed (NFC); recompose after
// lowercasing too, since case mapping can leave a sequence decomposed (J\u030c → j\u030c, not ǰ).
export function composeQuickOpenText(text: string): string {
  return NON_ASCII.test(text) ? text.normalize('NFC') : text
}

// Why: toLowerCase picks ς or σ by position in the word; fold both to σ so the two sides agree.
export function lowerQuickOpenText(text: string): string {
  return composeQuickOpenText(text.toLowerCase()).replaceAll('\u03c2', '\u03c3')
}

export type ComposedSearchQuery = { lower: string; composed: string | null }

// Compose after lowercasing; NFC first can leave J + U+030C split. ASCII
// queries skip the composed fallback, which only helps non-ASCII queries.
export function toComposedSearchQuery(query: string): ComposedSearchQuery {
  const lower = query.toLowerCase()
  return { lower, composed: NON_ASCII.test(lower) ? lower.normalize('NFC') : null }
}

// Plain match first keeps hits like 'cafe' in a decomposed 'Café'; the composed
// fallback lets typed text find names macOS stored decomposed (NFD).
export function matchComposedSearchText<T>(
  lowerText: string,
  query: ComposedSearchQuery,
  match: (text: string, query: string) => T | null
): T | null {
  const plain = match(lowerText, query.lower)
  if (plain !== null || query.composed === null) {
    return plain
  }
  const composedText = composeQuickOpenText(lowerText)
  // Already composed on both sides: the retry would repeat the plain miss.
  return composedText === lowerText && query.composed === query.lower
    ? null
    : match(composedText, query.composed)
}

const includesOrNull = (text: string, query: string): true | null =>
  text.includes(query) ? true : null

export function includesComposedSearchText(lowerText: string, query: ComposedSearchQuery): boolean {
  return matchComposedSearchText(lowerText, query, includesOrNull) !== null
}

function normalizeQuickOpenQuery(query: string): readonly QuickOpenQueryTerm[] {
  const lowerQuery = lowerQuickOpenText(query.trim().replace(/\\/g, '/'))
  // `./x` names the same file as `x` (compiler and grep output); a bare `./` keeps matching as typed.
  const terms = [
    ...new Set(lowerQuery.split(/\s+/).map((term) => term.replace(/^(?:\.\/)+(?!$)/, '')))
  ]
    .filter(Boolean)
    .sort()
  return terms.map((text) => ({
    text,
    withoutSeparators:
      text.includes('-') || text.includes('_') ? text.replace(/[-_]/g, '') : undefined
  }))
}

function scoreQuickOpenTerms(
  terms: readonly QuickOpenQueryTerm[],
  file: QuickOpenIndexedFile
): number | null {
  let score = 0
  for (const { text: term, withoutSeparators } of terms) {
    let termScore = fuzzyMatchIndexedFile(term, file)
    if (termScore === null && withoutSeparators !== undefined) {
      let fallback = fuzzyMatchIndexedFile(term, file, withoutSeparators)
      // Only camel-case boundaries can make a later start succeed where the greedy scan failed.
      const boundaries = fallback === null ? identifierBoundaries.get(file) : undefined
      if (boundaries) {
        const filenameStart = file.lowerPath.lastIndexOf('/', file.lowerPath.length - 2) + 1
        const parentStart = file.lowerPath.lastIndexOf('/', filenameStart - 2) + 1
        fallback =
          fuzzyMatchIndexedFile(term, file, withoutSeparators, filenameStart) ??
          fuzzyMatchIndexedFile(term, file, withoutSeparators, parentStart) ??
          (fuzzyMatchIndexedFile(withoutSeparators, file) === null
            ? null
            : matchQuickOpenSeparatorAlternatives(term, file.lowerPath, boundaries))
      }
      termScore = fallback === null ? null : fallback + 10
    }
    if (termScore === null) {
      return null
    }
    score += termScore
  }
  return score
}

function prepareFile(path: string, inputIndex: number, scanCamelCase = true): QuickOpenIndexedFile {
  // Listings run this per path on every open; ASCII paths (nearly all) skip Unicode work.
  const ascii = !NON_ASCII.test(path)
  const slashed = path.includes('\\') ? path.replace(/\\/g, '/') : path
  const searchPath = ascii ? slashed : composeQuickOpenText(slashed)
  const lowerPath = ascii ? searchPath.toLowerCase() : lowerQuickOpenText(searchPath)
  // A folder ends in `/`; its name is the segment before it.
  const nameEnd = lowerPath.endsWith('/') ? lowerPath.length - 1 : lowerPath.length
  const file = {
    path,
    lowerPath,
    lowerFilename: lowerPath.slice(lowerPath.lastIndexOf('/', nameEnd - 1) + 1, nameEnd),
    inputIndex
  }
  if (scanCamelCase && /[A-Z]/.test(searchPath)) {
    const boundaries = ascii
      ? asciiIdentifierBoundaries(searchPath)
      : unicodeIdentifierBoundaries(searchPath, lowerQuickOpenText)
    if (boundaries) {
      identifierBoundaries.set(file, boundaries)
    }
  }
  return file
}

function fuzzyMatchIndexedFile(
  query: string,
  file: QuickOpenIndexedFile,
  queryWithoutSeparators?: string,
  searchStart = 0
): number | null {
  const equivalentSeparators = queryWithoutSeparators !== undefined
  const { lowerPath } = file
  let qi = 0
  let score = 0
  let lastMatchIdx = -1

  while (qi < query.length) {
    const next = lastMatchIdx === -1 ? searchStart : lastMatchIdx + 1
    let ti = lowerPath.indexOf(query[qi], next)
    if (equivalentSeparators && (query[qi] === '-' || query[qi] === '_')) {
      for (const separator of ['-', '_', ' ']) {
        const alternate = lowerPath.indexOf(separator, next)
        if (alternate !== -1 && (ti === -1 || alternate < ti)) {
          ti = alternate
        }
      }
      if (lastMatchIdx >= 0 && ti !== next && identifierBoundaries.get(file)?.has(next)) {
        score += 2
        qi++
        continue
      }
    }
    if (ti === -1) {
      return null
    }
    const gap = lastMatchIdx === -1 ? 0 : ti - lastMatchIdx - 1
    score += gap
    // The path's start, `/`, `.`, `-`, or `_` when separators are equivalent, start a word.
    const before = ti > 0 ? lowerPath.charCodeAt(ti - 1) : 0
    if (
      ti === 0 ||
      before === 47 ||
      before === 46 ||
      before === 45 ||
      (equivalentSeparators && before === 95)
    ) {
      score -= 5
    }
    lastMatchIdx = ti
    qi++
  }

  if (
    equivalentSeparators
      ? filenameContainsSeparatorVariant(file.lowerFilename, query) ||
        file.lowerFilename.includes(queryWithoutSeparators ?? query)
      : file.lowerFilename.includes(query)
  ) {
    score -= 100
    score -= filenamePrefixBonus(file.lowerFilename, query, queryWithoutSeparators)
  }
  return score
}

/**
 * An exact filename or `query.ext` scores 100, any other filename prefix 50. The name starts after
 * one leading `.` unless the query starts with one, so `env` is exact for `.env`.
 */
function filenamePrefixBonus(
  filename: string,
  query: string,
  queryWithoutSeparators: string | undefined
): number {
  // PR #68214: separator-only terms get no filename-prefix tier in either branch.
  const separatorOnly = queryWithoutSeparators === '' || /^[-_]+$/.test(query)
  const nameStart = filename.charCodeAt(0) === 46 && query.charCodeAt(0) !== 46 ? 1 : 0
  let prefixEnd = -1
  if (!separatorOnly && queryWithoutSeparators === undefined) {
    prefixEnd = filename.startsWith(query, nameStart) ? nameStart + query.length : -1
  } else if (!separatorOnly && queryWithoutSeparators !== '') {
    // A separator-only query gets no bonus, so literal separators rank above their substitutes.
    prefixEnd = separatorEquivalentPrefixEnd(filename, queryWithoutSeparators ?? '', nameStart)
  }
  if (prefixEnd === -1) {
    return 0
  }
  return prefixEnd === filename.length || filename.lastIndexOf('.') === prefixEnd ? 100 : 50
}
