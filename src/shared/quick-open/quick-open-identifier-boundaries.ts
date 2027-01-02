const isUpper = (code: number): boolean => code >= 65 && code <= 90
const isLower = (code: number): boolean => code >= 97 && code <= 122

/** Where camelCase words start; in ASCII each character keeps its offset in the lowercased path. */
export function asciiIdentifierBoundaries(
  searchPath: string,
  mode: 'identifier' | 'filename' = 'identifier'
): Set<number> | undefined {
  let boundaries: Set<number> | undefined
  let segmentStart = 0
  const firstWord =
    mode === 'filename' && searchPath.startsWith('.') ? searchPath.search(/[^.]/) : 0
  for (let index = 1; index < searchPath.length; index++) {
    const previous = searchPath.charCodeAt(index - 1)
    if (
      mode === 'filename' &&
      (previous === 46 || previous === 45 || previous === 95 || previous === 32)
    ) {
      // A plain extension isn't a word. Keep the dot pending for names like .userProfile.
      segmentStart = index
      if ((previous !== 46 || index === firstWord) && /[a-zA-Z0-9]/.test(searchPath[index])) {
        boundaries ??= new Set()
        boundaries.add(index)
        segmentStart = 0
      }
    }
    if (!isUpper(searchPath.charCodeAt(index))) {
      continue
    }
    if (
      isLower(previous) ||
      (previous >= 48 && previous <= 57) ||
      (isUpper(previous) && isLower(searchPath.charCodeAt(index + 1)))
    ) {
      boundaries ??= new Set()
      // Include the start of a camel-case segment like .userProfile, but not a plain extension.
      if (segmentStart) {
        boundaries.add(segmentStart)
        segmentStart = 0
      }
      boundaries.add(index)
    }
  }
  return boundaries
}

// Match the preceding letter and its marks so the capital can begin the next word.
// An acronym gives up its last capital when a lowercase letter follows it.
const UNICODE_WORD_END =
  /[\p{Ll}\p{Lo}\p{Lm}\p{Nd}]\p{M}*(?=[\p{Lu}\p{Lt}])|[\p{Lu}\p{Lt}]\p{M}*(?=[\p{Lu}\p{Lt}]\p{M}*\p{Ll})/gu

export function unicodeIdentifierBoundaries(
  searchPath: string,
  lowerText: (text: string) => string
): Set<number> | undefined {
  let boundaries: Set<number> | undefined
  let wordStart = 0
  let lowerOffset = 0
  for (const match of searchPath.matchAll(UNICODE_WORD_END)) {
    const index = match.index + match[0].length
    // Lowercase and recompose each word together so offsets match the search key.
    lowerOffset += lowerText(searchPath.slice(wordStart, index)).length
    ;(boundaries ??= new Set()).add(lowerOffset)
    wordStart = index
  }
  return boundaries
}
