import {
  matchPaletteDocumentCompactQuery,
  matchPaletteDocumentTypoQuery,
  type CompactPaletteQuery
} from './compact-query-match'
import type { PaletteDocument, PaletteDocumentMatch } from './palette-document'
import {
  matchPaletteDocumentWordChainQuery,
  matchPaletteDocumentWordChainTypoQuery
} from './word-chain-match'

/** Whole-query matches that ignore spaces and separators, for documents the token matcher rejected. */
export function matchPaletteDocumentWholeQuery(
  document: PaletteDocument,
  query: CompactPaletteQuery
): PaletteDocumentMatch | null {
  return (
    matchPaletteDocumentCompactQuery(document, query) ??
    matchPaletteDocumentWordChainQuery(document, query)
  )
}

/** The same within the typo budget; ranks after every exact match. */
export function matchPaletteDocumentWholeQueryTypo(
  document: PaletteDocument,
  query: CompactPaletteQuery
): PaletteDocumentMatch | null {
  return (
    matchPaletteDocumentTypoQuery(document, query) ??
    matchPaletteDocumentWordChainTypoQuery(document, query)
  )
}
