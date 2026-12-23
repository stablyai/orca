const SLASH_CHAR_CODE = '/'.charCodeAt(0)
const COLON_CHAR_CODE = ':'.charCodeAt(0)

function isAsciiLetter(charCode: number): boolean {
  return (charCode >= 65 && charCode <= 90) || (charCode >= 97 && charCode <= 122)
}

/** Every normalized parent path R !== C for which isPathInsideOrEqual(R, C) holds. */
export function collectStrictAncestorPaths(normalizedPath: string): string[] {
  const ancestors: string[] = []
  let hasRootSlash = false
  for (let i = 0; i < normalizedPath.length; i += 1) {
    if (normalizedPath.charCodeAt(i) !== SLASH_CHAR_CODE) {
      continue
    }
    const prefix = normalizedPath.slice(0, i)
    if (prefix === '/') {
      hasRootSlash = true
    }
    ancestors.push(prefix)
  }
  if (
    !hasRootSlash &&
    normalizedPath.length > 1 &&
    normalizedPath.charCodeAt(0) === SLASH_CHAR_CODE
  ) {
    ancestors.push('/')
  }
  if (
    normalizedPath.length > 3 &&
    normalizedPath.charCodeAt(1) === COLON_CHAR_CODE &&
    normalizedPath.charCodeAt(2) === SLASH_CHAR_CODE &&
    isAsciiLetter(normalizedPath.charCodeAt(0))
  ) {
    ancestors.push(normalizedPath.slice(0, 3))
  }
  return ancestors
}
