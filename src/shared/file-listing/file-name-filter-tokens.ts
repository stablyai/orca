import { isClipboardTextByteLengthOverLimit } from '../clipboard/clipboard-text'
import { composeQuickOpenText, NON_ASCII } from '../quick-open/quick-open-path-search'

/** Explorer name-filter matching, shared so the host can filter a scan exactly like the renderer. */

export const FILE_NAME_FILTER_QUERY_MAX_BYTES = 2 * 1024

export function isFileNameFilterQueryTooLarge(
  query: string,
  maxBytes = FILE_NAME_FILTER_QUERY_MAX_BYTES
): boolean {
  return isClipboardTextByteLengthOverLimit(query, maxBytes)
}

// Scan whitespace without a split array on the renderer’s pasted-query hot path.
export function splitFileNameFilterTokens(query: string): string[] {
  const tokens: string[] = []
  let tokenStart = -1
  for (let index = 0; index <= query.length; index += 1) {
    const isEnd = index === query.length
    if (!isEnd && !isFileNameFilterWhitespace(query.charCodeAt(index))) {
      if (tokenStart === -1) {
        tokenStart = index
      }
      continue
    }
    if (tokenStart !== -1) {
      tokens.push(query.slice(tokenStart, index).toLowerCase())
      tokenStart = -1
    }
  }
  return tokens
}

function isFileNameFilterWhitespace(code: number): boolean {
  return (
    code === 32 ||
    (code >= 9 && code <= 13) ||
    code === 160 ||
    code === 5760 ||
    (code >= 8192 && code <= 8202) ||
    code === 8232 ||
    code === 8233 ||
    code === 8239 ||
    code === 8287 ||
    code === 12288 ||
    code === 65279
  )
}

export function prepareFileNameFilterPaths(paths: readonly string[]): {
  path: string
  lowerPath: string
  composedPath: string
}[] {
  return paths.map((path) => {
    const lowerPath = path.toLowerCase()
    return { path, lowerPath, composedPath: composeQuickOpenText(lowerPath) }
  })
}

export function createFileNameFilterMatcher(tokens: readonly string[]) {
  const composedTokens = tokens.map(composeQuickOpenText)
  const unicodeTokens = tokens.map((token) => NON_ASCII.test(token))
  const matches = (lowerPath: string, composedPath?: string): boolean => {
    for (let index = 0; index < tokens.length; index++) {
      if (lowerPath.includes(tokens[index])) {
        continue
      }
      if (!unicodeTokens[index]) {
        return false
      }
      composedPath ??= composeQuickOpenText(lowerPath)
      if (!composedPath.includes(composedTokens[index])) {
        return false
      }
    }
    return true
  }
  return { matches, usesUnicode: unicodeTokens.some(Boolean) }
}
