import {
  isExcludedDirectoryName,
  isSensitiveOrExcludedPath,
  VOCABULARY_LANGUAGE_KEYWORDS
} from './dictation-symbol-filters'
import {
  stripPemBlocks,
  stripQuotedStringLiterals,
  stripSensitivePatterns
} from './dictation-symbol-sanitizer'

export { isExcludedDirectoryName, isSensitiveOrExcludedPath }

const MIN_IDENTIFIER_LENGTH = 3
const MAX_IDENTIFIER_LENGTH = 64

const SECRET_PREFIX_RE =
  /^(?:sk[-_]|pk[-_]|rk[-_]|ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|glpat[-_]|xox[baprs]-|akia|asia|aiza|eyj|npm_|hf_|ssh-)/i
const PURE_HEX_RE = /^(?:0x)?[0-9a-f]{8,}$/i

const CODE_IDENT_RE =
  /(?<![\p{ID_Continue}$\u200C]|\u200D)[A-Za-z][A-Za-z0-9_]{2,63}(?![\p{ID_Continue}$\u200C]|\u200D)/gu
const KEBAB_IDENT_RE =
  /(?<![\p{ID_Continue}$\u200C/.-]|\u200D)[a-z][a-z0-9]*(?:-[a-z0-9]+)+(?![\p{ID_Continue}$\u200C/.-]|\u200D)/gu

/** Splits an identifier into spoken word segments along separators, camelCase, and acronym boundaries. */
function splitIdentifierWords(term: string): string[] {
  const separated = term
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[-_./]+/g, ' ')
  return separated.trim().split(/\s+/).filter(Boolean)
}

/** Produces deduplicated, lowercase spoken aliases when the spoken form differs from the raw term. */
export function generateSpokenAliases(term: string): string[] {
  const trimmed = term.trim()
  if (!trimmed) {
    return []
  }
  const words = splitIdentifierWords(trimmed)
  if (words.length < 2) {
    return []
  }
  const spoken = words.join(' ').toLowerCase()
  return spoken && spoken !== trimmed.toLowerCase() ? [spoken] : []
}

function looksHighEntropyOrTokenLike(token: string): boolean {
  if (PURE_HEX_RE.test(token) || SECRET_PREFIX_RE.test(token)) {
    return true
  }
  let digits = 0
  let upper = 0
  let lower = 0
  for (let index = 0; index < token.length; index += 1) {
    const code = token.charCodeAt(index)
    if (code >= 48 && code <= 57) {
      digits += 1
    } else if (code >= 65 && code <= 90) {
      upper += 1
    } else if (code >= 97 && code <= 122) {
      lower += 1
    }
  }
  if (token.length >= 14 && digits / token.length >= 0.4) {
    return true
  }
  if (token.length >= 20 && digits >= 4 && upper >= 3 && lower >= 3) {
    const longestSegment = Math.max(...token.split(/[-_]/).map((part) => part.length))
    if (longestSegment >= 20) {
      return true
    }
  }
  return false
}

function isAllowedVocabularyIdentifier(token: string): boolean {
  if (token.length < MIN_IDENTIFIER_LENGTH || token.length > MAX_IDENTIFIER_LENGTH) {
    return false
  }
  if (VOCABULARY_LANGUAGE_KEYWORDS.has(token.toLowerCase()) || looksHighEntropyOrTokenLike(token)) {
    return false
  }
  const words = splitIdentifierWords(token)
  if (words.length < 2) {
    return false
  }
  const hasKebab = token.includes('-')
  if (hasKebab && words.some((word) => word.length < 2)) {
    return false
  }
  let letterCount = 0
  let hasMultiLetterWord = false
  for (const word of words) {
    const letters = (word.match(/[A-Za-z]/g) ?? []).length
    letterCount += letters
    if (letters >= 2) {
      hasMultiLetterWord = true
    }
  }
  return letterCount >= 3 && hasMultiLetterWord
}

function collectIdentifiersFromSanitizedText(sanitized: string, counts: Map<string, number>): void {
  for (const match of sanitized.matchAll(CODE_IDENT_RE)) {
    const token = match[0]
    if (isAllowedVocabularyIdentifier(token)) {
      counts.set(token, (counts.get(token) ?? 0) + 1)
    }
  }
  for (const match of sanitized.matchAll(KEBAB_IDENT_RE)) {
    const token = match[0]
    if (isAllowedVocabularyIdentifier(token)) {
      counts.set(token, (counts.get(token) ?? 0) + 1)
    }
  }
}

/** Extracts compound technical identifiers from bounded source text, never literals, secrets, or keywords. */
export function extractWorkspaceIdentifiers(text: string, filePath?: string): Map<string, number> {
  const counts = new Map<string, number>()
  if (!text) {
    return counts
  }
  const withoutPem = stripPemBlocks(text)
  const withoutStrings = stripQuotedStringLiterals(withoutPem, filePath)
  collectIdentifiersFromSanitizedText(stripSensitivePatterns(withoutStrings), counts)
  return counts
}

/** Extracts only identifier-shaped tokens from conversation text; prose, URLs, and secrets are dropped. */
export function extractConversationIdentifiers(texts: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const text of texts) {
    if (!text) {
      continue
    }
    collectIdentifiersFromSanitizedText(stripSensitivePatterns(text), counts)
  }
  return counts
}
