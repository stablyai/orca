export const NON_ASCII = /[\u0080-\u{10ffff}]/u

// Why: macOS often stores names decomposed (NFD) while keyboards type composed (NFC); recompose after
// lowercasing too, since case mapping can leave a sequence decomposed (J\u030c → j\u030c, not ǰ).
export function composeQuickOpenText(text: string): string {
  return NON_ASCII.test(text) ? text.normalize('NFC') : text
}

// Why: toLowerCase picks ς or σ by position in the word; fold both to σ so the two sides agree.
export const foldFinalSigma = (text: string): string => text.replaceAll('\u03c2', '\u03c3')

export function lowerQuickOpenText(text: string): string {
  const lower = text.toLowerCase()
  return NON_ASCII.test(lower) ? foldFinalSigma(lower.normalize('NFC')) : lower
}

export type ComposedSearchQuery = { lower: string; composed: string | null; foldSigma: boolean }

// Compose after lowercasing; NFC first can leave J + U+030C split. ASCII
// queries skip the composed fallback, which only helps non-ASCII queries.
export function toComposedSearchQuery(query: string): ComposedSearchQuery {
  const lower = query.toLowerCase()
  if (!NON_ASCII.test(lower)) {
    return { lower, composed: null, foldSigma: false }
  }
  const composed = foldFinalSigma(lower.normalize('NFC'))
  return { lower, composed, foldSigma: composed.includes('\u03c3') }
}

// A query without σ matches a folded candidate exactly as an unfolded one, so only sigma queries fold.
export function composeSearchCandidate(lowerText: string, query: ComposedSearchQuery): string {
  if (!NON_ASCII.test(lowerText)) {
    return lowerText
  }
  const composed = lowerText.normalize('NFC')
  return query.foldSigma ? foldFinalSigma(composed) : composed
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
  if (!NON_ASCII.test(lowerText)) {
    // ASCII text is already composed and cannot hold the σ a sigma query needs.
    return query.foldSigma || query.composed === query.lower
      ? null
      : match(lowerText, query.composed)
  }
  const nfc = lowerText.normalize('NFC')
  const composedText = query.foldSigma ? foldFinalSigma(nfc) : nfc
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
