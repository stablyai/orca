import { isClipboardTextByteLengthOverLimit } from '../clipboard/clipboard-text'
import { foldSearchText } from '../locale-lowercase-index'
import { composeQuickOpenText, NON_ASCII } from '../quick-open/quick-open-path-search'
import { isWhitespaceCode } from '../text/whitespace-code'

/** Explorer name-filter matching, shared so the host can filter a scan exactly like the renderer. */

const FILE_NAME_FILTER_QUERY_MAX_BYTES = 2 * 1024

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
      tokens.push(lowerFileNameFilterText(withoutLeadingDotSlash(query.slice(tokenStart, index))))
      tokenStart = -1
    }
  }
  return tokens
}

// Why: listed paths are root-relative (`src/app.ts`), so a typed `./src/` must drop its `./` to match them.
function withoutLeadingDotSlash(token: string): string {
  return token.replace(/^(?:\.\/)+(?=.)/, '')
}

// Why: toLowerCase picks ς or σ by position in the word; fold both to σ so query and path agree.
export function foldFinalSigma(text: string): string {
  // The guard keeps names without ς, nearly all of them, about three times cheaper.
  return text.includes('\u03c2') ? text.replaceAll('\u03c2', '\u03c3') : text
}

// Why: Turkish İ/ı, dotted I and final sigma must fold like other searches so query and path agree.
export function lowerFileNameFilterText(text: string): string {
  return foldSearchText(text)
}

export function prepareFileNameFilterPaths(paths: readonly string[]): {
  path: string
  lowerPath: string
  composedPath: string
}[] {
  return paths.map((path) => {
    const lowerPath = lowerFileNameFilterText(path)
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
