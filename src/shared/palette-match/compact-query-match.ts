import { mapNormalizedRange } from './normalized-text'
import { paletteProfileAllowedQualities, type PaletteIndexedField } from './indexed-field'
import { resolvePaletteResultQualityClass } from './match-quality'
import {
  createPaletteFallbackRank,
  type PaletteDocument,
  type PaletteDocumentMatch,
  type PaletteTokenAssignment
} from './palette-document'
import { buildRangesByField } from './palette-match-rendering'

const SEPARATOR = /[\s\-_/.]/
export const DIGIT = /\p{N}/u
const COMPACT_QUERY_MIN_LENGTH = 4

/** `points` are whole code points, so edits and digit checks never split a surrogate pair. */
export type CompactText = {
  text: string
  points: readonly string[]
  /** Normalized-text offset of each code point. */
  offsets: readonly number[]
}

/** In code points. */
type ApproximateSpan = { start: number; end: number; distance: number }

/** Drops spaces and `-_/.` so word splits and separators never decide a match. */
function compactPaletteText(normalized: string): CompactText {
  let text = ''
  const points: string[] = []
  const offsets: number[] = []
  let index = 0
  for (const point of normalized) {
    if (!SEPARATOR.test(point)) {
      text += point
      points.push(point)
      offsets.push(index)
    }
    index += point.length
  }
  return { text, points, offsets }
}

/** Edits allowed for a compact query: none under 4 chars, 1 up to 7, 2 from 8. */
function compactQueryTypoBudget(length: number): number {
  if (length < COMPACT_QUERY_MIN_LENGTH) {
    return 0
  }
  return length < 8 ? 1 : 2
}

// Reused across calls: allocating DP rows per field dominated the cost at 500 workspaces.
let scratch = new Int32Array(256)

/**
 * Sellers' approximate substring DP: O(pattern·text), exits once every row cell exceeds the budget.
 * A span starts on the pattern's first letter, which typos never touch.
 */
function findApproximateSubstring(
  pattern: readonly string[],
  text: readonly string[],
  maxEdits: number
): ApproximateSpan | null {
  const m = pattern.length
  const n = text.length
  if (m === 0 || n < m - maxEdits) {
    return null
  }
  const width = n + 1
  if (scratch.length < width * 4) {
    scratch = new Int32Array(width * 8)
  }
  // Rows: cost (previous, current) then match start (previous, current), swapped by offset.
  let previous = 0
  let current = width
  let previousStart = width * 2
  let currentStart = width * 3
  const blocked = maxEdits + 1
  // Digits in the text never take part in an edit, like digits in the query.
  const digits = text.some((point) => DIGIT.test(point))
    ? text.map((point) => DIGIT.test(point))
    : null
  for (let j = 0; j <= n; j += 1) {
    scratch[previous + j] = text[j] === pattern[0] ? 0 : blocked
    scratch[previousStart + j] = j
  }
  for (let i = 1; i <= m; i += 1) {
    // Column 0 would mean the first letter was dropped.
    scratch[current] = blocked
    scratch[currentStart] = 0
    let rowMinimum = blocked
    const character = pattern[i - 1]
    for (let j = 1; j <= n; j += 1) {
      const inFirst = i === 1
      const digit = digits?.[j - 1] ?? false
      const substitute =
        character === text[j - 1]
          ? scratch[previous + j - 1]
          : inFirst || digit
            ? blocked
            : scratch[previous + j - 1] + 1
      const skipPattern = inFirst ? blocked : scratch[previous + j] + 1
      const skipText = digit ? blocked : scratch[current + j - 1] + 1
      let cost = substitute
      let start = scratch[previousStart + j - 1]
      if (skipPattern < cost) {
        cost = skipPattern
        start = scratch[previousStart + j]
      }
      if (skipText < cost) {
        cost = skipText
        start = scratch[currentStart + j - 1]
      }
      scratch[current + j] = cost
      scratch[currentStart + j] = start
      if (cost < rowMinimum) {
        rowMinimum = cost
      }
    }
    if (rowMinimum > maxEdits) {
      return null
    }
    ;[previous, current] = [current, previous]
    ;[previousStart, currentStart] = [currentStart, previousStart]
  }
  let best: ApproximateSpan | null = null
  for (let j = 1; j <= n; j += 1) {
    const cost = scratch[previous + j]
    if (cost <= maxEdits && (!best || cost < best.distance)) {
      best = { start: scratch[previousStart + j], end: j, distance: cost }
    }
  }
  return best
}

export type TextSpan = { start: number; end: number }

/** One field's highlighted spans, in normalized-text offsets. */
export type CompactMatchPart = { field: PaletteIndexedField; spans: readonly TextSpan[] }

function compactSpanToText(compact: CompactText, span: ApproximateSpan): TextSpan {
  const last = span.end - 1
  return {
    start: compact.offsets[span.start],
    end: compact.offsets[last] + compact.points[last].length
  }
}

/** `distance` is the edit count: 0 for separator-blind or word-prefix matches. */
export function toCompactMatch(
  parts: readonly CompactMatchPart[],
  distance: number
): PaletteDocumentMatch {
  const quality = distance === 0 ? 'compact' : 'typo'
  const assignments: PaletteTokenAssignment[] = parts.map(({ field, spans }) => ({
    tokenIndex: 0,
    fieldId: field.id,
    quality,
    ranges: spans.map((span) => mapNormalizedRange(field.text, span.start, span.end))
  }))
  return {
    qualityClass: resolvePaletteResultQualityClass({
      worstQuality: quality,
      usesSupportingEvidence: false
    }),
    rank: {
      ...createPaletteFallbackRank(),
      // 1 separator-blind equality, 2 edit-distance recovery: keeps normalized ahead of fuzzy.
      recovery: distance === 0 ? 1 : 2,
      wordMatch: 1,
      coverage: parts.some(({ field }) => field.role === 'primary') ? 0 : 1,
      recoveryTokenCount: 1,
      strength: distance === 0 ? 4 : 5,
      placement: parts[0].spans[0].start === 0 ? 0 : 2
    },
    assignments,
    rangesByField: buildRangesByField(assignments),
    supportingEvidence: []
  }
}

/** -1 when `unitIndex` splits a surrogate pair, so a lone-surrogate query never spans half a code point. */
function pointIndexAt(compact: CompactText, unitIndex: number): number {
  if (compact.text.length === compact.points.length) {
    return unitIndex
  }
  let point = 0
  let units = 0
  while (units < unitIndex) {
    units += compact.points[point].length
    point += 1
  }
  return units === unitIndex ? point : -1
}

const compactByField = new WeakMap<PaletteIndexedField, CompactText>()

// Documents are memoized across keystrokes, so each field is compacted once.
function compactField(field: PaletteIndexedField): CompactText {
  let compact = compactByField.get(field)
  if (!compact) {
    compact = compactPaletteText(field.text.normalized)
    compactByField.set(field, compact)
  }
  return compact
}

export type CompactPaletteQuery = { text: string; points: readonly string[]; maxEdits: number }

/** Null when the compact query is too short to search across separators. */
export function prepareCompactPaletteQuery(normalizedQuery: string): CompactPaletteQuery | null {
  const { text, points } = compactPaletteText(normalizedQuery)
  if (points.length < COMPACT_QUERY_MIN_LENGTH) {
    return null
  }
  // Digits are identifiers (PR numbers, ports), where a one-off edit names a different thing.
  return { text, points, maxEdits: DIGIT.test(text) ? 0 : compactQueryTypoBudget(points.length) }
}

export function searchableFields(
  document: PaletteDocument,
  quality: 'compact' | 'typo'
): PaletteIndexedField[] {
  return document.visibleFields.filter(
    (field) =>
      field.role !== 'container' &&
      !field.identifier &&
      paletteProfileAllowedQualities(field.profile).includes(quality)
  )
}

/**
 * Whole-query fallback for documents the per-token matcher rejected, e.g.
 * `garden relayhub` -> "GardenRelay Hub"; ranks after every token match.
 */
export function matchPaletteDocumentCompactQuery(
  document: PaletteDocument,
  query: CompactPaletteQuery
): PaletteDocumentMatch | null {
  for (const field of searchableFields(document, 'compact')) {
    const compact = compactField(field)
    for (
      let index = compact.text.indexOf(query.text);
      index !== -1;
      index = compact.text.indexOf(query.text, index + 1)
    ) {
      const start = pointIndexAt(compact, index)
      const end = pointIndexAt(compact, index + query.text.length)
      if (start !== -1 && end !== -1) {
        const span = { start, end, distance: 0 }
        return toCompactMatch([{ field, spans: [compactSpanToText(compact, span)] }], 0)
      }
    }
  }
  return null
}

/** Bounded edit-distance variant of the compact fallback; ranks after it. */
export function matchPaletteDocumentTypoQuery(
  document: PaletteDocument,
  query: CompactPaletteQuery
): PaletteDocumentMatch | null {
  if (query.maxEdits === 0) {
    return null
  }
  let best: { field: PaletteIndexedField; compact: CompactText; span: ApproximateSpan } | null =
    null
  for (const field of searchableFields(document, 'typo')) {
    const compact = compactField(field)
    const span = findApproximateSubstring(query.points, compact.points, query.maxEdits)
    if (span && (!best || span.distance < best.span.distance)) {
      best = { field, compact, span }
    }
  }
  return best
    ? toCompactMatch(
        [{ field: best.field, spans: [compactSpanToText(best.compact, best.span)] }],
        best.span.distance
      )
    : null
}
