const URI_TOKEN_DELIMITER_CHAR_PATTERN = /[\s"'`<>()[\]{}|]/

export function isInsideRemoteUri(lineText: string, startIndex: number, prefix: string): boolean {
  const atIndex = startIndex - prefix.length - 1
  if (lineText[atIndex] !== '@' || atIndex === 0) {
    return false
  }
  if (URI_TOKEN_DELIMITER_CHAR_PATTERN.test(lineText[atIndex - 1]!)) {
    return false
  }
  if (prefix.includes(':')) {
    return true
  }
  let schemeStart = atIndex
  while (schemeStart > 0 && !URI_TOKEN_DELIMITER_CHAR_PATTERN.test(lineText[schemeStart - 1]!)) {
    schemeStart -= 1
  }
  return lineText.slice(schemeStart, atIndex).includes('://')
}
