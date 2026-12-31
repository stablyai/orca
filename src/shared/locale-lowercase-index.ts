export type LocaleLowercaseIndex = {
  text: string
  originalStartByNormalizedOffset: number[] | null
  originalEndByNormalizedOffset: number[] | null
}

// Each substitution keeps its UTF-16 width, so an index over the result still maps to the input.
// Keep ASCII escapes here so the orcad server bundle stays ASCII-only.
const SINGLE_QUOTES = String.raw`\u2018\u2019\u201a\u201b\u2032\u2035\u2039\u203a\uff07`
const DOUBLE_QUOTES = String.raw`\u201c\u201d\u201e\u201f\u2033\u2036\u00ab\u00bb\uff02`
const SINGLE_QUOTE = new RegExp(`[${SINGLE_QUOTES}]`, 'g')
const DOUBLE_QUOTE = new RegExp(`[${DOUBLE_QUOTES}]`, 'g')
export const foldSearchVariants = (text: string): string =>
  text.replace(SINGLE_QUOTE, "'").replace(DOUBLE_QUOTE, '"').replaceAll('\u03c2', '\u03c3')

// Turkish pairs I with \u0131 and \u0130 with i; folding all four to i matches them on any system locale.
const foldTurkishI = (text: string): string => text.replace(/[\u0130\u0131]/g, 'i')
// \u0130 may also be stored as I plus a combining dot; dropping the dot makes both spellings equal.
const foldDottedI = (text: string): string => foldTurkishI(text).replace(/(?<=[Ii])\u0307/g, '')

// Capital sigma counts because lowercasing can turn it into a final sigma.
const NEEDS_SEARCH_FOLD = new RegExp(
  String.raw`[${SINGLE_QUOTES}${DOUBLE_QUOTES}\u0130\u0131\u0307\u03a3\u03c2]`
)

export function buildSearchFoldIndex(text: string, trackOffsets = true): LocaleLowercaseIndex {
  return buildLocaleLowercaseIndex(foldSearchVariants(text), trackOffsets)
}

// The old wire modes keep locale casing, with (true) or without (false) quote and sigma folding.
export type FindFoldMode = boolean | 'turkish-i'

export function findFoldedText(text: string, mode: FindFoldMode): string {
  if (mode === 'turkish-i') {
    return foldSearchText(text, mode)
  }
  return buildLocaleLowercaseIndex(text, false, mode).text
}

/** Whole-string folding for a yes/no match, skipping the per-character offset walk. */
export function foldSearchText(text: string, mode: FindFoldMode = 'turkish-i'): string {
  if (mode === 'turkish-i' && !NEEDS_SEARCH_FOLD.test(text)) {
    return text.toLowerCase()
  }
  const variants = mode ? foldSearchVariants(text) : text
  if (mode !== 'turkish-i') {
    // Match the index's isolated casing for final sigma and Turkish, Azeri or Lithuanian accents.
    return variants
      .replace(/\u03a3|[IJ\u012e](?=\p{M})/gu, (letter) =>
        letter === '\u03a3' ? '\u03c3' : letter.toLocaleLowerCase()
      )
      .toLocaleLowerCase()
  }
  return foldDottedI(variants).toLowerCase().replaceAll('\u03c2', '\u03c3')
}

export function buildContextualLocaleLowercaseIndex(original: string): LocaleLowercaseIndex {
  const text = foldDottedI(original).toLowerCase()
  // Only a dropped combining dot changes the length.
  if (text.length !== original.length) {
    return { ...buildLocaleLowercaseIndex(original), text }
  }
  return {
    text,
    originalStartByNormalizedOffset: null,
    originalEndByNormalizedOffset: null
  }
}

export function buildLocaleLowercaseIndex(
  input: string,
  trackOffsets = true,
  // Omission keeps locale-independent casing without folding quotes or final sigma.
  mode?: FindFoldMode
): LocaleLowercaseIndex {
  const text = mode ? foldSearchVariants(input) : input
  const legacyLocale = typeof mode === 'boolean'
  // ASCII has no contextual casing or multi-unit characters, so every offset stays identical.
  if (!/[\u0080-\uffff]/.test(text)) {
    return {
      text: legacyLocale ? text.toLocaleLowerCase() : text.toLowerCase(),
      originalStartByNormalizedOffset: null,
      originalEndByNormalizedOffset: null
    }
  }

  let normalized = ''
  let originalStartByNormalizedOffset: number[] | null = null
  let originalEndByNormalizedOffset: number[] | null = null
  let originalOffset = 0

  const source = legacyLocale ? text : foldTurkishI(text)
  for (const char of source) {
    const dropsDot =
      !legacyLocale && char === '\u0307' && /[Ii]/.test(source.charAt(originalOffset - 1))
    const normalizedChar = legacyLocale
      ? char.toLocaleLowerCase()
      : dropsDot
        ? ''
        : char.toLowerCase()
    const originalEnd = originalOffset + char.length
    if (
      trackOffsets &&
      !originalStartByNormalizedOffset &&
      (char.length !== 1 || normalizedChar.length !== 1)
    ) {
      originalStartByNormalizedOffset = Array.from({ length: originalOffset }, (_, index) => index)
      originalEndByNormalizedOffset = Array.from(
        { length: originalOffset },
        (_, index) => index + 1
      )
    }
    // Both units of a surrogate pair map to the whole character, so a match never splits it.
    for (let i = 0; i < normalizedChar.length; i += 1) {
      originalStartByNormalizedOffset?.push(originalOffset)
      originalEndByNormalizedOffset?.push(originalEnd)
    }
    if (dropsDot && originalEndByNormalizedOffset) {
      originalEndByNormalizedOffset[originalEndByNormalizedOffset.length - 1] = originalEnd
    }
    normalized += normalizedChar
    originalOffset = originalEnd
  }

  return {
    text: normalized,
    originalStartByNormalizedOffset,
    originalEndByNormalizedOffset
  }
}
