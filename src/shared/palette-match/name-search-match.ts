import { foldSearchVariants } from '../locale-lowercase-index'
import { prepareCompactPaletteQuery, type CompactPaletteQuery } from './compact-query-match'
import { matchPaletteDocument } from './match-document'
import { normalizePaletteText } from './normalized-text'
import { buildPaletteDocument, type PaletteDocument } from './palette-document'
import { preparePaletteQuery, type PreparedPaletteQuery } from './palette-query'
import {
  matchPaletteDocumentWholeQuery,
  matchPaletteDocumentWholeQueryTypo
} from './palette-whole-query-fallbacks'

/** A search box's text, prepared once per keystroke for filtering many rows. */
export type NameSearchQuery =
  | {
      kind: 'palette'
      prepared: Extract<PreparedPaletteQuery, { state: 'ready' }>
      compact: CompactPaletteQuery | null
      /** Typo recovery runs only once nothing matched exactly, as in the desktop palette. */
      typos: boolean
    }
  /** A query the palette rejects as too large still filters, by plain substring. */
  | { kind: 'literal'; normalized: string }

/** Null for a blank query, which lists everything. */
export function prepareNameSearchQuery(search: string): NameSearchQuery | null {
  // Smart quotes and final sigma fold here, as in every other search, keeping case for word splits.
  const query = foldSearchVariants(search)
  const prepared = preparePaletteQuery(query)
  if (prepared.state === 'ready') {
    return {
      kind: 'palette',
      prepared,
      compact: prepareCompactPaletteQuery(prepared.normalized),
      typos: false
    }
  }
  const normalized = normalizePaletteText(query).normalized.trim()
  return prepared.state === 'empty' || !normalized ? null : { kind: 'literal', normalized }
}

/** Field indexes whose `left/right` query tokens must span both fields, as desktop's `repo/name`. */
export type NameSearchFieldPair = readonly [left: number, right: number]

/** For workspace rows searched as `[name, branch, repo, ...]`: `repo/branch` and `repo/name`. */
export const WORKSPACE_NAME_SEARCH_PAIRS: readonly NameSearchFieldPair[] = [
  [2, 1],
  [2, 0]
]

const DOCUMENT_CACHE_LIMIT = 4000
// Rows keep their names across keystrokes, so each one is segmented once.
const documentCache = new Map<string, PaletteDocument>()

function documentFor(
  fields: readonly (string | null | undefined)[],
  pairs: readonly NameSearchFieldPair[]
): PaletteDocument {
  const texts = fields.map((field) => foldSearchVariants(field ?? ''))
  const key = `${pairs.join(';')}\u0000${texts.join('\u0000')}`
  let document = documentCache.get(key)
  if (!document) {
    if (documentCache.size >= DOCUMENT_CACHE_LIMIT) {
      documentCache.clear()
    }
    document = buildPaletteDocument({
      id: key,
      visibleFields: texts.map((text, index) => ({
        id: `field-${index}`,
        profile: 'structured-label',
        text,
        role: index === 0 ? 'primary' : 'secondary',
        destinationEligible: index === 0
      })),
      compositePairs: pairs.map(([left, right]) => ({
        leftFieldId: `field-${left}`,
        rightFieldId: `field-${right}`
      })),
      evidence: []
    })
    documentCache.set(key, document)
  }
  return document
}

/**
 * The workspace palette's rules as a yes/no filter: its token matcher, then the whole query
 * with spaces and `-_/.` ignored (also skipping words and across fields), then those within
 * the typo budget when `query.typos` is on. The first field is the row's name.
 */
export function nameSearchMatches(
  query: NameSearchQuery,
  fields: readonly (string | null | undefined)[],
  pairs: readonly NameSearchFieldPair[] = []
): boolean {
  if (query.kind === 'literal') {
    return fields.some(
      (field) =>
        field &&
        normalizePaletteText(foldSearchVariants(field)).normalized.includes(query.normalized)
    )
  }
  const document = documentFor(fields, pairs)
  const { prepared, compact } = query
  if (
    matchPaletteDocument({
      document,
      tokens: prepared.tokens,
      normalizedQuery: prepared.normalized,
      tokenCountBeforeDeduplication: prepared.tokenCountBeforeDeduplication
    })
  ) {
    return true
  }
  return Boolean(
    compact &&
    (matchPaletteDocumentWholeQuery(document, compact) ??
      (query.typos ? matchPaletteDocumentWholeQueryTypo(document, compact) : null))
  )
}

/** The same query with typo recovery on, for a list where nothing matched exactly. */
export function withNameSearchTypos(query: NameSearchQuery): NameSearchQuery | null {
  return query.kind === 'palette' && query.compact && !query.typos
    ? { ...query, typos: true }
    : null
}

/** Items whose fields match, retrying with typos only when none matched exactly; all for a blank query. */
export function filterByNameSearch<T>(
  items: readonly T[],
  query: NameSearchQuery | null,
  fieldsOf: (item: T) => readonly (string | null | undefined)[]
): T[] {
  if (!query) {
    return [...items]
  }
  const exact = items.filter((item) => nameSearchMatches(query, fieldsOf(item)))
  const typoQuery = exact.length === 0 ? withNameSearchTypos(query) : null
  return typoQuery ? items.filter((item) => nameSearchMatches(typoQuery, fieldsOf(item))) : exact
}
