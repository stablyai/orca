import {
  canRegexFollowPunct,
  canRegexFollowWord,
  detectSanitizerSyntax,
  isLikelyFloorDivision,
  supportsDashComments,
  supportsHashComments,
  supportsJsRegexLiterals,
  supportsSlashBlockComments,
  supportsSlashLineComments,
  tryConsumeJsRegexLiteral,
  type SanitizerSyntax
} from './dictation-symbol-syntax'

const PEM_BLOCK_RE = /-----BEGIN [A-Z0-9 ]+-----(?:[\s\S]*?-----END [A-Z0-9 ]+-----|[\s\S]*$)/g
const URL_RE = /\bhttps?:\/\/[^\s'"`<>()]+/gi
const EMAIL_RE =
  /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}\b/g
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const JWT_RE = /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}(?:\.[A-Za-z0-9_-]{6,})?\b/g
const CREDENTIAL_TOKEN_RE =
  /\b(?:(?:sk|pk|rk)[-_][A-Za-z0-9_-]{8,}|(?:ghp|gho|ghu|ghs|ghr|github_pat|glpat|npm|hf)[_-][A-Za-z0-9_-]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,})\b/g

const SENSITIVE_KEY_RE =
  /(?:password|passwd|pwd|secret|token|api[-_]?key|private[-_]?key|credential|passphrase|auth|bearer|cookie|session[-_]?id|client[-_]?secret|access[-_]?key|signing[-_]?key)/i

const WORD_CHAR_RE = /[\p{ID_Continue}]/u
const IDENT_WORD_CHAR_RE = /[A-Za-z0-9_$]/
const PYTHON_STRING_PREFIXES = new Set(['r', 'u', 'b', 'f', 'fr', 'rf', 'br', 'rb'])
const MAX_QUOTED_KEY_LENGTH = 128
const MAX_TYPE_ANNOTATION_SCAN_CHARS = 128

function isKeyCharCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 45 ||
    code === 46
  )
}

function isHorizontalSpace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t'
}

function isPythonStringPrefixBefore(text: string, quoteIndex: number): boolean {
  for (const len of [2, 1]) {
    if (quoteIndex < len) {
      continue
    }
    const prefix = text.slice(quoteIndex - len, quoteIndex).toLowerCase()
    if (!PYTHON_STRING_PREFIXES.has(prefix)) {
      continue
    }
    const beforePrefix = quoteIndex > len ? text[quoteIndex - len - 1] : undefined
    if (!beforePrefix || !WORD_CHAR_RE.test(beforePrefix)) {
      return true
    }
  }
  return false
}

function isPythonPrefixAt(text: string, start: number): number {
  for (const len of [2, 1]) {
    const quotePos = start + len
    if (quotePos >= text.length) {
      continue
    }
    const quoteCh = text[quotePos]
    if (quoteCh !== '"' && quoteCh !== "'") {
      continue
    }
    if (PYTHON_STRING_PREFIXES.has(text.slice(start, quotePos).toLowerCase())) {
      return len
    }
  }
  return 0
}

function consumeQuotedValueEnd(text: string, quoteStart: number): number {
  const quote = text[quoteStart]!
  const triple =
    (quote === '"' || quote === "'") &&
    text[quoteStart + 1] === quote &&
    text[quoteStart + 2] === quote
  let index = quoteStart + (triple ? 3 : 1)
  while (index < text.length) {
    const ch = text[index]!
    if (ch === '\\' && index + 1 < text.length) {
      index += 2
      continue
    }
    if (triple) {
      if (ch === quote && text[index + 1] === quote && text[index + 2] === quote) {
        return index + 3
      }
    } else if (ch === quote) {
      return index + 1
    } else if (quote !== '`' && (ch === '\n' || ch === '\r')) {
      return index
    }
    index += 1
  }
  return index
}

function consumeAssignmentValueEnd(text: string, valueStart: number): number {
  const prefixLen = isPythonPrefixAt(text, valueStart)
  const effectiveStart = valueStart + prefixLen
  const first = text[effectiveStart]
  if (first === '"' || first === "'" || first === '`') {
    return consumeQuotedValueEnd(text, effectiveStart)
  }
  let index = valueStart
  while (index < text.length) {
    const ch = text[index]!
    if (
      ch === '\r' ||
      ch === '\n' ||
      ch === ';' ||
      ch === ',' ||
      ch === ')' ||
      ch === ']' ||
      ch === '}'
    ) {
      break
    }
    index += 1
  }
  return index
}

function findTypeAnnotationEquals(text: string, start: number): number {
  const limit = Math.min(text.length, start + MAX_TYPE_ANNOTATION_SCAN_CHARS)
  let depth = 0
  for (let index = start; index < limit; index += 1) {
    const ch = text[index]!
    if (ch === '\r' || ch === '\n' || ch === ';' || ch === '"' || ch === "'" || ch === '`') {
      return -1
    }
    if (ch === '[' || ch === '(' || ch === '<') {
      depth += 1
      continue
    }
    if (ch === ']' || ch === ')' || ch === '>') {
      if (depth === 0) {
        return -1
      }
      depth -= 1
      continue
    }
    if (depth === 0 && (ch === ',' || ch === '{' || ch === '}')) {
      return -1
    }
    if (depth === 0 && ch === '=') {
      const prev = index > start ? text[index - 1] : ''
      const next = text[index + 1]
      if (next !== '=' && next !== '>' && prev !== '!' && prev !== '<' && prev !== '>') {
        return index
      }
    }
  }
  return -1
}

function skipHorizontalSpaces(text: string, start: number): number {
  let index = start
  while (index < text.length && isHorizontalSpace(text[index])) {
    index += 1
  }
  return index
}

function maskPreservingNewlines(slice: string): string {
  let out = ''
  for (let index = 0; index < slice.length; index += 1) {
    out += slice[index] === '\n' ? '\n' : ' '
  }
  return out
}

function matchQuotedKey(
  text: string,
  quoteStart: number
): { key: string; afterKey: number } | null {
  const quote = text[quoteStart]!
  const limit = Math.min(text.length, quoteStart + 1 + MAX_QUOTED_KEY_LENGTH)
  let index = quoteStart + 1
  while (index < limit && isKeyCharCode(text.charCodeAt(index))) {
    index += 1
  }
  if (index === quoteStart + 1 || text[index] !== quote) {
    return null
  }
  return { key: text.slice(quoteStart + 1, index), afterKey: index + 1 }
}

/**
 * Single-pass O(n) sensitive assignment redactor covering unquoted, quoted, and type-annotated
 * assignments without regex backtracking (guards against ReDoS and CWE-200/201 leaks).
 */
function redactSensitiveAssignments(text: string): string {
  const out: string[] = []
  let index = 0
  while (index < text.length) {
    const ch = text[index]!
    let key: string | null = null
    let keyTokenEnd = index

    if (ch === '"' || ch === "'") {
      const matched = matchQuotedKey(text, index)
      if (matched) {
        key = matched.key
        keyTokenEnd = matched.afterKey
      }
    } else if (isKeyCharCode(text.charCodeAt(index))) {
      let end = index + 1
      while (end < text.length && isKeyCharCode(text.charCodeAt(end))) {
        end += 1
      }
      key = text.slice(index, end)
      keyTokenEnd = end
    }

    if (key === null) {
      out.push(ch)
      index += 1
      continue
    }

    let cursor = keyTokenEnd
    if (text[cursor] === '?') {
      cursor += 1
    }
    const delimPos = skipHorizontalSpaces(text, cursor)
    const delim = text[delimPos]
    const isEquals = delim === '=' && text[delimPos + 1] !== '=' && text[delimPos + 1] !== '>'
    const isColon = delim === ':' && text[delimPos + 1] !== ':' && text[delimPos + 1] !== '/'

    if ((isEquals || isColon) && SENSITIVE_KEY_RE.test(key)) {
      const maskStart = skipHorizontalSpaces(text, delimPos + 1)
      let rhsStart = maskStart
      if (isColon) {
        const annotationEq = findTypeAnnotationEquals(text, maskStart)
        if (annotationEq !== -1) {
          rhsStart = skipHorizontalSpaces(text, annotationEq + 1)
        }
      }
      // Redact from immediately after `:` or `=` through the full RHS so unquoted `key: A=B`
      // values never leave `A` unmasked (CWE-200), while still consuming quoted RHS values after `=`.
      const valueEnd = consumeAssignmentValueEnd(text, rhsStart)
      if (valueEnd > maskStart) {
        out.push(text.slice(index, maskStart))
        out.push(maskPreservingNewlines(text.slice(maskStart, valueEnd)))
        index = valueEnd
        continue
      }
    }

    out.push(text.slice(index, keyTokenEnd))
    index = keyTokenEnd
  }
  return out.join('')
}

export function stripPemBlocks(text: string): string {
  return text.replace(PEM_BLOCK_RE, ' ')
}

export function stripSensitivePatterns(text: string): string {
  let scrubbed = text
    .replace(PEM_BLOCK_RE, ' ')
    .replace(URL_RE, ' ')
    .replace(UUID_RE, ' ')
    .replace(JWT_RE, ' ')
    .replace(CREDENTIAL_TOKEN_RE, ' ')
  if (scrubbed.includes('@')) {
    scrubbed = scrubbed.replace(EMAIL_RE, ' ')
  }
  return redactSensitiveAssignments(scrubbed)
}

type StringScanState = {
  syntax: SanitizerSyntax
  quote: '"' | "'" | '`' | null
  quoteLen: 1 | 3
  inLineComment: boolean
  inBlockComment: boolean
  canStartRegex: boolean
  afterMemberDot: boolean
  templateBraceDepths: number[]
}

function advanceInsideQuote(
  text: string,
  index: number,
  state: StringScanState,
  out: string[]
): number {
  const ch = text[index]!
  if (ch === '\\' && index + 1 < text.length) {
    out.push(' ', text[index + 1] === '\n' ? '\n' : ' ')
    return index + 1
  }
  if (state.quote === '`' && state.quoteLen === 1 && ch === '$' && text[index + 1] === '{') {
    state.templateBraceDepths.push(1)
    state.quote = null
    state.canStartRegex = true
    state.afterMemberDot = false
    out.push(' ', ' ')
    return index + 1
  }
  if (state.quoteLen === 3) {
    if (ch === state.quote && text[index + 1] === state.quote && text[index + 2] === state.quote) {
      state.quote = null
      state.quoteLen = 1
      state.canStartRegex = false
      state.afterMemberDot = false
      out.push(' ', ' ', ' ')
      return index + 2
    }
  } else if (ch === state.quote) {
    state.quote = null
    state.canStartRegex = false
    state.afterMemberDot = false
    out.push(' ')
    return index
  } else if (ch === '\n' && state.quote !== '`') {
    state.quote = null
    state.canStartRegex = true
    state.afterMemberDot = false
    out.push('\n')
    return index
  }
  out.push(ch === '\n' ? '\n' : ' ')
  return index
}

function tryOpenStringQuote(
  text: string,
  index: number,
  state: StringScanState,
  out: string[]
): number | null {
  const ch = text[index]!
  if (ch === '`') {
    state.quote = '`'
    state.quoteLen = 1
    state.afterMemberDot = false
    out.push(' ')
    return index
  }
  if (ch !== '"' && ch !== "'") {
    return null
  }
  const isTriple = text[index + 1] === ch && text[index + 2] === ch
  if (ch === "'" && !isTriple) {
    const prev = index > 0 ? text[index - 1]! : ''
    if (prev && WORD_CHAR_RE.test(prev) && !isPythonStringPrefixBefore(text, index)) {
      return null
    }
  }
  state.quote = ch
  state.quoteLen = isTriple ? 3 : 1
  state.afterMemberDot = false
  out.push(' ')
  if (isTriple) {
    out.push(' ', ' ')
    return index + 2
  }
  return index
}

function tryAdvanceTemplateBrace(ch: string, state: StringScanState, out: string[]): boolean {
  const depth = state.templateBraceDepths.at(-1)
  if (depth === undefined) {
    return false
  }
  if (ch === '{') {
    state.templateBraceDepths[state.templateBraceDepths.length - 1] = depth + 1
    state.canStartRegex = true
    state.afterMemberDot = false
    out.push(ch)
    return true
  }
  if (ch === '}') {
    state.afterMemberDot = false
    if (depth === 1) {
      state.templateBraceDepths.pop()
      state.quote = '`'
      state.quoteLen = 1
      out.push(' ')
    } else {
      state.templateBraceDepths[state.templateBraceDepths.length - 1] = depth - 1
      state.canStartRegex = false
      out.push(ch)
    }
    return true
  }
  return false
}

function tryStartComment(
  text: string,
  index: number,
  state: StringScanState,
  out: string[]
): number | null {
  const ch = text[index]!
  if (ch === '#' && supportsHashComments(state.syntax)) {
    state.inLineComment = true
    out.push(' ')
    return index
  }
  if (ch === '-' && text[index + 1] === '-' && supportsDashComments(state.syntax)) {
    state.inLineComment = true
    out.push(' ', ' ')
    return index + 1
  }
  if (
    ch === '/' &&
    text[index + 1] === '/' &&
    supportsSlashLineComments(state.syntax) &&
    (index === 0 || text[index - 1] !== ':')
  ) {
    if (state.syntax === 'auto' && isLikelyFloorDivision(text, index)) {
      return null
    }
    state.inLineComment = true
    out.push(' ', ' ')
    return index + 1
  }
  if (ch === '/' && text[index + 1] === '*' && supportsSlashBlockComments(state.syntax)) {
    state.inBlockComment = true
    out.push(' ', ' ')
    return index + 1
  }
  return null
}

function advanceCodeChar(
  text: string,
  index: number,
  state: StringScanState,
  out: string[]
): number {
  const ch = text[index]!
  if (IDENT_WORD_CHAR_RE.test(ch)) {
    let end = index + 1
    while (end < text.length && IDENT_WORD_CHAR_RE.test(text[end]!)) {
      end += 1
    }
    const word = text.slice(index, end)
    out.push(word)
    // Property names like `stats.return` or `stats?.return` are member accesses, not keywords.
    state.canStartRegex = !state.afterMemberDot && canRegexFollowWord(word)
    state.afterMemberDot = false
    return end - 1
  }
  if ((ch === '+' && text[index + 1] === '+') || (ch === '-' && text[index + 1] === '-')) {
    out.push(ch, ch)
    // Preserve canStartRegex: postfix `x++`/`x--` keeps false (division next); prefix keeps true.
    state.afterMemberDot = false
    return index + 1
  }
  if (ch === '.') {
    if (text[index + 1] === '.' && text[index + 2] === '.') {
      out.push('.', '.', '.')
      state.canStartRegex = true
      state.afterMemberDot = false
      return index + 2
    }
    out.push('.')
    state.canStartRegex = false
    state.afterMemberDot = true
    return index
  }
  out.push(ch)
  if (ch !== ' ' && ch !== '\t' && ch !== '\r' && ch !== '\n') {
    state.canStartRegex = canRegexFollowPunct(ch)
    state.afterMemberDot = false
  }
  return index
}

/**
 * Masks language-appropriate comments, JS regex literals, and string-literal static text
 * (including Python prefixed and triple-quoted strings) while preserving code identifiers and
 * template `${...}` expressions.
 */
export function stripQuotedStringLiterals(text: string, filePath?: string): string {
  const out: string[] = []
  const state: StringScanState = {
    syntax: detectSanitizerSyntax(filePath),
    quote: null,
    quoteLen: 1,
    inLineComment: false,
    inBlockComment: false,
    canStartRegex: true,
    afterMemberDot: false,
    templateBraceDepths: []
  }

  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index]!
    if (state.inLineComment) {
      state.inLineComment = ch !== '\n'
      out.push(ch === '\n' ? '\n' : ' ')
      continue
    }
    if (state.inBlockComment) {
      if (ch === '*' && text[index + 1] === '/') {
        state.inBlockComment = false
        out.push(' ', ' ')
        index += 1
      } else {
        out.push(ch === '\n' ? '\n' : ' ')
      }
      continue
    }
    if (state.quote !== null) {
      index = advanceInsideQuote(text, index, state, out)
      continue
    }
    if (ch === '/' && state.canStartRegex && supportsJsRegexLiterals(state.syntax)) {
      const regexEnd = tryConsumeJsRegexLiteral(text, index)
      if (regexEnd !== null) {
        out.push(' '.repeat(regexEnd - index + 1))
        state.canStartRegex = false
        state.afterMemberDot = false
        index = regexEnd
        continue
      }
    }
    const commentEnd = tryStartComment(text, index, state, out)
    if (commentEnd !== null) {
      index = commentEnd
      continue
    }
    if (tryAdvanceTemplateBrace(ch, state, out)) {
      continue
    }
    const openedAt = tryOpenStringQuote(text, index, state, out)
    if (openedAt !== null) {
      index = openedAt
      continue
    }
    index = advanceCodeChar(text, index, state, out)
  }
  return out.join('')
}
