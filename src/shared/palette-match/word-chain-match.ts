import {
  DIGIT,
  searchableFields,
  toCompactMatch,
  type CompactMatchPart,
  type CompactPaletteQuery,
  type TextSpan
} from './compact-query-match'
import type { PaletteIndexedField } from './indexed-field'
import type { PaletteDocument, PaletteDocumentMatch } from './palette-document'
import type { PaletteWord } from './text-segments'
import { PALETTE_TYPO_MIN_LENGTH } from './typo-distance'

type ChainPiece = { fieldIndex: number; span: TextSpan }

type Chain = { pieces: ChainPiece[]; distance: number }

/** Entered fields are a 32-bit mask. */
const MAX_CHAIN_FIELDS = 30

// Shorter pieces would let initials ("hc") match far too many names.
const WORD_PREFIX_MIN_PIECE = 2

type Points = readonly string[]

const wordPointsByField = new WeakMap<PaletteIndexedField, readonly Points[]>()

function wordPoints(field: PaletteIndexedField): readonly Points[] {
  let points = wordPointsByField.get(field)
  if (!points) {
    points = field.words.map((word) => Array.from(word.text))
    wordPointsByField.set(field, points)
  }
  return points
}

function samePoints(a: Points, b: Points): boolean {
  return a.length === b.length && a.every((point, index) => point === b[index])
}

/**
 * Levenshtein distance from word text `a` to query text `b`, or `max + 1` as soon as every
 * cell of a row exceeds `max`. Digits in `a` are never substituted or dropped.
 */
function boundedEditDistance(a: Points, b: Points, max: number): number {
  if (Math.abs(a.length - b.length) > max) {
    return max + 1
  }
  const blocked = max + 1
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j)
  let droppedDigit = false
  for (let i = 1; i <= a.length; i += 1) {
    const digit = DIGIT.test(a[i - 1])
    droppedDigit ||= digit
    const current = [droppedDigit ? blocked : i]
    let rowMinimum = current[0]
    for (let j = 1; j <= b.length; j += 1) {
      const same = a[i - 1] === b[j - 1]
      const cost = Math.min(
        previous[j - 1] + (same ? 0 : digit ? blocked : 1),
        digit ? blocked : previous[j] + 1,
        current[j - 1] + 1
      )
      current.push(cost)
      rowMinimum = Math.min(rowMinimum, cost)
    }
    if (rowMinimum > max) {
      return max + 1
    }
    previous = current
  }
  return previous[b.length]
}

/** Edits for one word-prefix piece against its query slice; short pieces must match exactly. */
function pieceDistance(prefix: Points, slice: Points, budget: number): number {
  if (samePoints(prefix, slice)) {
    return 0
  }
  return Math.min(prefix.length, slice.length) < PALETTE_TYPO_MIN_LENGTH
    ? budget + 1
    : boundedEditDistance(prefix, slice, budget)
}

/** First word from `from` that starts at or after `end`, so overlapping words never reread text. */
function nextWordAfter(words: readonly PaletteWord[], from: number, end: number): number {
  let index = from
  while (index < words.length && words[index].start < end) {
    index += 1
  }
  return index
}

/**
 * Splits the query into word prefixes, in order, skipping whole words, across one or more
 * fields with `maxEdits` shared by the pieces: `gardenhub` -> **Garden**Relay**Hub**,
 * `orchardgarden` -> host **Orchard** + **Garden**Relay, `testcluater` -> **Test**Lab **Cluster**.
 * Inside one field the words keep their order; each field is entered once, in any order.
 */
function matchWordChain(
  query: Points,
  fields: readonly PaletteIndexedField[],
  maxEdits: number
): Chain | null {
  const words = fields.map(wordPoints)
  const failed = new Set<string>()
  const visit = (
    queryIndex: number,
    fieldIndex: number,
    wordIndex: number,
    entered: number,
    contiguous: boolean,
    budget: number
  ): Chain | null => {
    if (queryIndex === query.length) {
      return { pieces: [], distance: 0 }
    }
    if (fieldIndex >= 0) {
      const chain = fromWord(queryIndex, fieldIndex, wordIndex, entered, contiguous, budget)
      if (chain) {
        return chain
      }
    }
    for (let next = 0; next < fields.length; next += 1) {
      if (!(entered & (1 << next))) {
        const chain = fromWord(queryIndex, next, 0, entered, false, budget)
        if (chain) {
          return chain
        }
      }
    }
    return null
  }
  // Takes a prefix of word `w` or skips to the next one; memoized per word, so long names stay linear.
  const fromWord = (
    queryIndex: number,
    fieldIndex: number,
    w: number,
    entered: number,
    contiguous: boolean,
    budget: number
  ): Chain | null => {
    if (w >= words[fieldIndex].length) {
      return null
    }
    const key = `${queryIndex}:${fieldIndex}:${w}:${entered}:${contiguous}:${budget}`
    if (failed.has(key)) {
      return null
    }
    const chain =
      takeWord(queryIndex, fieldIndex, w, entered, contiguous, budget) ??
      fromWord(queryIndex, fieldIndex, w + 1, entered, false, budget)
    if (!chain) {
      failed.add(key)
    }
    return chain
  }
  const takeWord = (
    queryIndex: number,
    fieldIndex: number,
    w: number,
    entered: number,
    contiguous: boolean,
    budget: number
  ): Chain | null => {
    const word = words[fieldIndex][w]
    // Typos never touch a piece's first letter, which keeps the search narrow.
    if (word[0] !== query[queryIndex]) {
      return null
    }
    const { start } = fields[fieldIndex].words[w]
    const remaining = query.length - queryIndex
    // One letter only when it directly continues a whole previous word (`servera` -> Server + A).
    const shortest = contiguous ? 1 : WORD_PREFIX_MIN_PIECE
    // Longest piece first, so the highlight covers whole words where it can.
    for (let length = Math.min(word.length, remaining + budget); length >= shortest; length -= 1) {
      const prefix = word.slice(0, length)
      const slack = length < PALETTE_TYPO_MIN_LENGTH ? 0 : budget
      const longestTaken = Math.min(remaining, length + slack)
      for (let taken = Math.max(1, length - slack); taken <= longestTaken; taken += 1) {
        const distance = pieceDistance(prefix, query.slice(queryIndex, queryIndex + taken), budget)
        if (distance > budget) {
          continue
        }
        const end = start + prefix.join('').length
        const rest = visit(
          queryIndex + taken,
          fieldIndex,
          nextWordAfter(fields[fieldIndex].words, w + 1, end),
          entered | (1 << fieldIndex),
          length === word.length,
          budget - distance
        )
        if (rest) {
          return {
            pieces: [{ fieldIndex, span: { start, end } }, ...rest.pieces],
            distance: distance + rest.distance
          }
        }
      }
    }
    return null
  }
  return visit(0, -1, 0, 0, false, maxEdits)
}

function groupByField(
  fields: readonly PaletteIndexedField[],
  pieces: readonly ChainPiece[]
): CompactMatchPart[] {
  const parts: { field: PaletteIndexedField; spans: TextSpan[] }[] = []
  for (const piece of pieces) {
    const field = fields[piece.fieldIndex]
    const part = parts.find((entry) => entry.field === field)
    if (part) {
      part.spans.push(piece.span)
    } else {
      parts.push({ field, spans: [piece.span] })
    }
  }
  return parts
}

function matchPaletteDocumentWordChain(
  document: PaletteDocument,
  query: CompactPaletteQuery,
  quality: 'compact' | 'typo',
  maxEdits: number
): PaletteDocumentMatch | null {
  const fields = searchableFields(document, quality)
    .filter((field) => field.words.length)
    .slice(0, MAX_CHAIN_FIELDS)
  const chain = matchWordChain(query.points, fields, maxEdits)
  // One piece is a plain prefix, which the substring passes already cover.
  return chain && chain.pieces.length > 1
    ? toCompactMatch(groupByField(fields, chain.pieces), chain.distance)
    : null
}

/** Exact word-prefix chains, within one field or across fields. */
export function matchPaletteDocumentWordChainQuery(
  document: PaletteDocument,
  query: CompactPaletteQuery
): PaletteDocumentMatch | null {
  return matchPaletteDocumentWordChain(document, query, 'compact', 0)
}

/** Typo fallback for queries that skip words or fields, which the substring typo pass cannot bridge. */
export function matchPaletteDocumentWordChainTypoQuery(
  document: PaletteDocument,
  query: CompactPaletteQuery
): PaletteDocumentMatch | null {
  return query.maxEdits === 0
    ? null
    : matchPaletteDocumentWordChain(document, query, 'typo', query.maxEdits)
}
