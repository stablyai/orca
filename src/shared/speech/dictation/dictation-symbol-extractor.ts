import {
  isExcludedDirectoryName,
  isSensitiveOrExcludedPath,
  VOCABULARY_LANGUAGE_KEYWORDS
} from './dictation-symbol-filters'

export { isExcludedDirectoryName, isSensitiveOrExcludedPath }

const MIN_IDENTIFIER_LENGTH = 3
const MAX_IDENTIFIER_LENGTH = 64

const PEM_BLOCK_RE = /-----BEGIN [A-Z0-9 ]+-----(?:[\s\S]*?-----END [A-Z0-9 ]+-----|[\s\S]*$)/g
const URL_RE = /\bhttps?:\/\/[^\s'"`<>()]+/gi
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const JWT_RE = /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}(?:\.[A-Za-z0-9_-]{6,})?\b/g
const CREDENTIAL_TOKEN_RE =
  /\b(?:(?:sk|pk|rk)[-_][A-Za-z0-9_-]{8,}|(?:ghp|gho|ghu|ghs|ghr|github_pat|glpat|npm|hf)[_-][A-Za-z0-9_-]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,})\b/g
const SENSITIVE_ASSIGNMENT_RE =
  /(\b[A-Za-z0-9_.-]*(?:password|passwd|pwd|secret|token|api[-_]?key|private[-_]?key|credential|passphrase|auth|bearer|cookie|session[-_]?id|client[-_]?secret|access[-_]?key|signing[-_]?key)[A-Za-z0-9_.-]*\b[ \t]*[:=][ \t]*)([^\r\n;,)\]}]+)/gi

const SECRET_PREFIX_RE =
  /^(?:sk[-_]|pk[-_]|rk[-_]|ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|glpat[-_]|xox[baprs]-|akia|asia|aiza|eyj|npm_|hf_|ssh-)/i
const PURE_HEX_RE = /^(?:0x)?[0-9a-f]{8,}$/i

const CODE_IDENT_RE = /(?<![\p{L}\p{N}_$])[A-Za-z][A-Za-z0-9_]{2,63}(?![\p{L}\p{N}_$])/gu
const KEBAB_IDENT_RE = /(?<![\p{L}\p{N}_$/.-])[a-z][a-z0-9]*(?:-[a-z0-9]+)+(?![\p{L}\p{N}_$/.-])/gu
const WORD_CHAR_RE = /[\p{L}\p{N}_]/u

function stripSensitivePatterns(text: string): string {
  return text
    .replace(PEM_BLOCK_RE, ' ')
    .replace(URL_RE, ' ')
    .replace(EMAIL_RE, ' ')
    .replace(UUID_RE, ' ')
    .replace(JWT_RE, ' ')
    .replace(CREDENTIAL_TOKEN_RE, ' ')
    .replace(SENSITIVE_ASSIGNMENT_RE, '$1 ')
}

/**
 * Masks string-literal static text in source code while preserving code identifiers and template
 * `${...}` expressions so hardcoded string values (e.g. passwords/secrets) never enter vocabulary.
 */
function stripQuotedStringLiterals(text: string): string {
  const out: string[] = []
  let quote: '"' | "'" | '`' | null = null
  const templateBraceDepths: number[] = []

  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index]!
    if (quote !== null) {
      if (ch === '\\' && index + 1 < text.length) {
        out.push(' ')
        index += 1
        out.push(text[index] === '\n' ? '\n' : ' ')
        continue
      }
      if (quote === '`' && ch === '$' && text[index + 1] === '{') {
        templateBraceDepths.push(1)
        quote = null
        out.push(' ', ' ')
        index += 1
        continue
      }
      if (ch === quote) {
        quote = null
        out.push(' ')
        continue
      }
      if (ch === '\n' && quote !== '`') {
        quote = null
        out.push('\n')
        continue
      }
      out.push(ch === '\n' ? '\n' : ' ')
      continue
    }

    const depth = templateBraceDepths.at(-1)
    if (depth !== undefined) {
      if (ch === '{') {
        templateBraceDepths[templateBraceDepths.length - 1] = depth + 1
        out.push(ch)
        continue
      }
      if (ch === '}') {
        if (depth === 1) {
          templateBraceDepths.pop()
          quote = '`'
          out.push(' ')
        } else {
          templateBraceDepths[templateBraceDepths.length - 1] = depth - 1
          out.push(ch)
        }
        continue
      }
    }

    if (ch === '"' || ch === '`') {
      quote = ch
      out.push(' ')
      continue
    }
    if (ch === "'") {
      const prev = index > 0 ? text[index - 1]! : ''
      if (!prev || !WORD_CHAR_RE.test(prev)) {
        quote = "'"
        out.push(' ')
        continue
      }
    }
    out.push(ch)
  }
  return out.join('')
}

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
export function extractWorkspaceIdentifiers(text: string): Map<string, number> {
  const counts = new Map<string, number>()
  if (!text) {
    return counts
  }
  const withoutPem = text.replace(PEM_BLOCK_RE, ' ')
  const withoutStrings = stripQuotedStringLiterals(withoutPem)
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
