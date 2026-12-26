import { isClipboardTextByteLengthOverLimit } from '../clipboard/clipboard-text'
import { asciiIdentifierBoundaries } from '../quick-open/quick-open-identifier-boundaries'
import { composeQuickOpenText, NON_ASCII } from '../quick-open/quick-open-path-search'
import { isWhitespaceCode } from '../text/whitespace-code'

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
    if (!isEnd && !isWhitespaceCode(query.charCodeAt(index))) {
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

// Word prefixes can be ambiguous: "tapv" can match T + Ap + V in TableAppleView.
export function matchFileNameInitials(
  path: string,
  lowerPath: string,
  token: string,
  ranges?: [number, number][]
): boolean {
  if (path === lowerPath || token.length < 2 || !/^[a-z0-9]+$/.test(token)) {
    return false
  }
  const name = path.slice(path.lastIndexOf('/') + 1)
  const lower = lowerPath.slice(lowerPath.lastIndexOf('/') + 1)
  if (name === lower || token.length > name.length || name.length !== lower.length) {
    return false
  }
  if (!lower.includes(token[0]) || !lower.includes(token.slice(-1))) {
    return false
  }
  const boundaries = asciiIdentifierBoundaries(name, 'filename')
  if (!boundaries) {
    return false
  }

  // Any shorter prefix is also reachable. Save the first way to reach it only for visible highlights.
  const spans: [number, number][] | undefined = ranges ? [] : undefined
  let longest = 0
  let start = 0
  boundaries.add(name.length)
  for (const end of boundaries) {
    for (let prefix = longest; prefix >= 0; prefix--) {
      let at = prefix
      for (let i = start; i < end && lower[i] === token[at]; i++) {
        at++
        if (spans) {
          spans[at] ??= [start, i + 1]
        }
      }
      longest = Math.max(longest, at)
    }
    if (longest === token.length) {
      while (ranges && spans && longest > 0) {
        const span = spans[longest]
        ranges.push(span)
        longest -= span[1] - span[0]
      }
      return true
    }
    start = end
  }
  return false
}

export function createFileNameFilterMatcher(tokens: readonly string[]) {
  const composedTokens = tokens.map(composeQuickOpenText)
  const unicodeTokens = tokens.map((token) => NON_ASCII.test(token))
  const matches = (lowerPath: string, composedPath?: string, path?: string): boolean => {
    for (let index = 0; index < tokens.length; index++) {
      if (lowerPath.includes(tokens[index])) {
        continue
      }
      if (!unicodeTokens[index]) {
        if (path && matchFileNameInitials(path, lowerPath, tokens[index])) {
          continue
        }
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
