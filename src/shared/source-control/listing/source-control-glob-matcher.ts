import {
  composeQuickOpenText,
  includesComposedSearchText,
  NON_ASCII,
  toComposedSearchQuery,
  type ComposedSearchQuery
} from '../../quick-open/quick-open-path-search'
import {
  expandBracePatterns,
  hasGlobSyntax,
  tokenizeGlobPattern,
  type CharClassMatcher,
  type GlobToken
} from './source-control-glob-parser'

type CompiledGlobVariant = {
  tokens: readonly GlobToken[]
  composedTokens: readonly GlobToken[] | null
}

export type CompiledFilterRule =
  | { kind: 'plain'; negated: boolean; rootAnchored: boolean; query: ComposedSearchQuery }
  | {
      kind: 'glob'
      negated: boolean
      matchBasename: boolean
      variants: readonly CompiledGlobVariant[]
    }

export type PreparedCandidatePath = {
  lowerPath: string
  lowerBasename: string
  composedPath: string | null
  composedBasename: string | null
}

export function normalizeSourceControlFilterPath(rawPath: string): string {
  const slashed = rawPath.includes('\\') ? rawPath.replace(/\\/g, '/') : rawPath
  return slashed.replace(/^(?:\.\/+|\/+)/, '').replace(/\/{2,}/g, '/')
}

function unescapeFilterDelimiters(pattern: string): string {
  return pattern.replace(/\\([,!{}[\]])/g, '$1')
}

export function compileFilterRule(rawToken: string): CompiledFilterRule | null {
  let working = rawToken.trim()
  if (!working) {
    return null
  }
  let negated = false
  if (working.startsWith('\\!')) {
    working = working.slice(1)
  } else if (working.startsWith('!')) {
    negated = true
    working = working.slice(1).trim()
    if (!working) {
      return null
    }
  }
  working = working.replace(/\\(?![,!{}[\]])/g, '/')

  let rootAnchored = false
  if (working.startsWith('./') || working.startsWith('/')) {
    rootAnchored = true
    working = working.replace(/^(?:\.\/+|\/+)/, '')
    if (!working) {
      return null
    }
  }
  working = working.replace(/\/{2,}/g, '/')

  // Trailing slash denotes a directory prefix (e.g. `generated/` -> `**/generated/**`, `/dist/` -> `dist/**`).
  const isTrailingDirectory = working.endsWith('/')
  if (isTrailingDirectory) {
    const dirBody = working.replace(/\/+$/, '')
    if (!dirBody) {
      return null
    }
    working = !rootAnchored && !dirBody.includes('/') ? `**/${dirBody}/**` : `${dirBody}/**`
  }

  if (!isTrailingDirectory && !hasGlobSyntax(working)) {
    const plain = unescapeFilterDelimiters(working)
    return plain
      ? { kind: 'plain', negated, rootAnchored, query: toComposedSearchQuery(plain) }
      : null
  }

  const expanded = expandBracePatterns(working)
  const matchBasename = !rootAnchored && !working.includes('/')
  const variants: CompiledGlobVariant[] = expanded.map((variant) => {
    const lower = unescapeFilterDelimiters(variant).toLowerCase()
    const composed = NON_ASCII.test(lower) ? lower.normalize('NFC') : null
    return {
      tokens: tokenizeGlobPattern(lower),
      composedTokens: composed && composed !== lower ? tokenizeGlobPattern(composed) : null
    }
  })
  return { kind: 'glob', negated, matchBasename, variants }
}

export function prepareCandidatePath(rawPath: string): PreparedCandidatePath {
  const lowerPath = normalizeSourceControlFilterPath(rawPath).toLowerCase()
  const slashIndex = lowerPath.lastIndexOf('/')
  const lowerBasename = slashIndex === -1 ? lowerPath : lowerPath.slice(slashIndex + 1)
  const composedPath = NON_ASCII.test(lowerPath) ? composeQuickOpenText(lowerPath) : null
  const composedSlash = composedPath === null ? -1 : composedPath.lastIndexOf('/')
  const composedBasename =
    composedPath === null
      ? null
      : composedSlash === -1
        ? composedPath
        : composedPath.slice(composedSlash + 1)
  return { lowerPath, lowerBasename, composedPath, composedBasename }
}

function matchesCharClass(matcher: CharClassMatcher, ch: string): boolean {
  const code = ch.charCodeAt(0)
  let matched = matcher.chars.includes(ch)
  if (!matched) {
    for (const range of matcher.ranges) {
      if (code >= range.start && code <= range.end) {
        matched = true
        break
      }
    }
  }
  return matcher.negated ? !matched : matched
}

/** O(n * m) non-backtracking glob matcher immune to ReDoS. */
function matchGlobTokens(tokens: readonly GlobToken[], text: string): boolean {
  const n = text.length
  let reachable = new Uint8Array(n + 1)
  reachable[0] = 1

  for (const token of tokens) {
    const next = new Uint8Array(n + 1)
    let anyReachable = false

    if (token.kind === 'literal') {
      const { value } = token
      const len = value.length
      for (let i = 0; i <= n - len; i += 1) {
        if (reachable[i] && text.startsWith(value, i)) {
          next[i + len] = 1
          anyReachable = true
        }
      }
    } else if (token.kind === 'anyChar') {
      for (let i = 0; i < n; i += 1) {
        if (reachable[i] && text.charCodeAt(i) !== 47) {
          next[i + 1] = 1
          anyReachable = true
        }
      }
    } else if (token.kind === 'charClass') {
      for (let i = 0; i < n; i += 1) {
        if (reachable[i] && text.charCodeAt(i) !== 47 && matchesCharClass(token.matcher, text[i])) {
          next[i + 1] = 1
          anyReachable = true
        }
      }
    } else if (token.kind === 'star') {
      let active = false
      for (let i = 0; i <= n; i += 1) {
        if (reachable[i]) {
          active = true
        }
        if (active) {
          next[i] = 1
          anyReachable = true
        }
        if (i < n && text.charCodeAt(i) === 47) {
          active = false
        }
      }
    } else if (token.kind === 'globstar') {
      let active = false
      for (let i = 0; i <= n; i += 1) {
        if (reachable[i]) {
          active = true
        }
        if (active) {
          next[i] = 1
          anyReachable = true
        }
      }
    } else {
      // globstarDir (`**/`): matches zero or more directory segments starting at start or after '/'.
      let active = false
      for (let i = 0; i <= n; i += 1) {
        const atBoundary = i === 0 || text.charCodeAt(i - 1) === 47
        if (reachable[i] && atBoundary) {
          active = true
          next[i] = 1
          anyReachable = true
        } else if (active && i > 0 && text.charCodeAt(i - 1) === 47) {
          next[i] = 1
          anyReachable = true
        }
      }
    }

    if (!anyReachable) {
      return false
    }
    reachable = next
  }

  return reachable[n] === 1
}

export function matchesCompiledFilterRule(
  candidate: PreparedCandidatePath,
  rule: CompiledFilterRule
): boolean {
  if (rule.kind === 'plain') {
    if (rule.rootAnchored) {
      return (
        candidate.lowerPath.startsWith(rule.query.lower) ||
        (rule.query.composed !== null &&
          candidate.composedPath !== null &&
          candidate.composedPath.startsWith(rule.query.composed))
      )
    }
    return includesComposedSearchText(candidate.lowerPath, rule.query)
  }

  for (const variant of rule.variants) {
    if (
      matchGlobTokens(variant.tokens, candidate.lowerPath) ||
      (rule.matchBasename && matchGlobTokens(variant.tokens, candidate.lowerBasename))
    ) {
      return true
    }
    if (candidate.composedPath !== null) {
      const composedTokens = variant.composedTokens ?? variant.tokens
      if (
        matchGlobTokens(composedTokens, candidate.composedPath) ||
        (rule.matchBasename &&
          candidate.composedBasename !== null &&
          matchGlobTokens(composedTokens, candidate.composedBasename))
      ) {
        return true
      }
    }
  }
  return false
}
