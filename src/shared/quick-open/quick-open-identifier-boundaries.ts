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

export function unicodeIdentifierBoundaries(
  searchPath: string,
  lowerText: (text: string) => string
): Set<number> | undefined {
  const boundaries = new Set<number>()
  let wordStart = 0
  let lowerOffset = 0
  for (let index = 0; index < searchPath.length; index++) {
    if (
      index > 0 &&
      /[A-Z]/.test(searchPath[index]) &&
      (/[a-z0-9]/.test(searchPath[index - 1]) ||
        (/[A-Z]/.test(searchPath[index - 1]) && /[a-z]/.test(searchPath[index + 1] ?? '')))
    ) {
      // Lowercase and recompose each word together so offsets match the search key.
      lowerOffset += lowerText(searchPath.slice(wordStart, index)).length
      boundaries.add(lowerOffset)
      wordStart = index
    }
  }
  return boundaries.size > 0 ? boundaries : undefined
}
