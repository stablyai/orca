export type SanitizerSyntax =
  | 'auto'
  | 'js'
  | 'c-family'
  | 'python'
  | 'hash-comment'
  | 'sql'
  | 'dash-comment'

const PYTHON_EXTENSIONS = new Set(['py', 'pyi', 'pyw'])
const JS_EXTENSIONS = new Set(['js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'mts', 'cts'])
const C_FAMILY_EXTENSIONS = new Set([
  'c',
  'h',
  'cc',
  'cpp',
  'cxx',
  'hpp',
  'hh',
  'go',
  'rs',
  'java',
  'swift',
  'kt',
  'kts',
  'scala',
  'dart',
  'cs',
  'php',
  'css',
  'scss',
  'less',
  'jsonc'
])
const HASH_COMMENT_EXTENSIONS = new Set([
  'sh',
  'bash',
  'zsh',
  'fish',
  'yaml',
  'yml',
  'toml',
  'rb',
  'pl',
  'pm',
  'r',
  'conf',
  'ini'
])
const HASH_COMMENT_BASENAMES = new Set([
  'makefile',
  'dockerfile',
  'gemfile',
  'rakefile',
  'justfile'
])
const SQL_EXTENSIONS = new Set(['sql'])
const DASH_COMMENT_EXTENSIONS = new Set(['lua', 'hs', 'elm', 'ada'])

const REGEX_PREFIX_KEYWORDS = new Set([
  'return',
  'case',
  'throw',
  'in',
  'of',
  'instanceof',
  'typeof',
  'void',
  'delete',
  'yield',
  'await',
  'else',
  'do',
  'new',
  'export',
  'default'
])

const REGEX_ALLOWING_PUNCT = new Set([
  '(',
  '[',
  '{',
  ',',
  ';',
  ':',
  '=',
  '!',
  '?',
  '&',
  '|',
  '^',
  '~',
  '+',
  '-',
  '*',
  '%',
  '<',
  '>'
])

const OPERAND_END_RE = /[\p{ID_Continue})\]]/u
const FLOOR_DIV_RHS_START_RE = /[\p{ID_Continue}(+\-~]/u
const ID_CONTINUE_RE = /[\p{ID_Continue}]/u
const REGEX_FLAG_RE = /[A-Za-z]/

export function detectSanitizerSyntax(filePath?: string): SanitizerSyntax {
  if (!filePath) {
    return 'auto'
  }
  const normalized = filePath.replace(/\\/g, '/')
  const base = (normalized.slice(normalized.lastIndexOf('/') + 1) || normalized).toLowerCase()
  if (HASH_COMMENT_BASENAMES.has(base)) {
    return 'hash-comment'
  }
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) {
    return 'auto'
  }
  const ext = base.slice(dot + 1)
  if (PYTHON_EXTENSIONS.has(ext)) {
    return 'python'
  }
  if (JS_EXTENSIONS.has(ext)) {
    return 'js'
  }
  if (C_FAMILY_EXTENSIONS.has(ext)) {
    return 'c-family'
  }
  if (HASH_COMMENT_EXTENSIONS.has(ext)) {
    return 'hash-comment'
  }
  if (SQL_EXTENSIONS.has(ext)) {
    return 'sql'
  }
  if (DASH_COMMENT_EXTENSIONS.has(ext)) {
    return 'dash-comment'
  }
  return 'auto'
}

export function supportsSlashLineComments(syntax: SanitizerSyntax): boolean {
  return syntax === 'auto' || syntax === 'js' || syntax === 'c-family'
}

export function supportsSlashBlockComments(syntax: SanitizerSyntax): boolean {
  return syntax === 'auto' || syntax === 'js' || syntax === 'c-family' || syntax === 'sql'
}

export function supportsHashComments(syntax: SanitizerSyntax): boolean {
  return syntax === 'python' || syntax === 'hash-comment'
}

export function supportsDashComments(syntax: SanitizerSyntax): boolean {
  return syntax === 'sql' || syntax === 'dash-comment'
}

export function supportsJsRegexLiterals(syntax: SanitizerSyntax): boolean {
  return syntax === 'auto' || syntax === 'js'
}

/**
 * In extensionless (`auto`) scans, distinguishes Python floor division (`a // b`) from a C/JS line
 * comment (`// comment`) in O(N) total time across the input by stopping at the next `//`, `#`, or
 * newline without rescanning the remainder of the line.
 */
export function isLikelyFloorDivision(text: string, slashIndex: number): boolean {
  let prev = slashIndex - 1
  while (prev >= 0 && (text[prev] === ' ' || text[prev] === '\t')) {
    prev -= 1
  }
  if (prev < 0 || !OPERAND_END_RE.test(text[prev]!)) {
    return false
  }
  let rhsStart = slashIndex + 2
  while (rhsStart < text.length && (text[rhsStart] === ' ' || text[rhsStart] === '\t')) {
    rhsStart += 1
  }
  if (rhsStart >= text.length || !FLOOR_DIV_RHS_START_RE.test(text[rhsStart]!)) {
    return false
  }
  let inWord = false
  let hadWordThenSpace = false
  for (let pos = rhsStart; pos < text.length; pos += 1) {
    const ch = text[pos]!
    if (ch === '\n' || ch === '\r' || ch === '#') {
      break
    }
    if (ch === '/' && text[pos + 1] === '/') {
      break
    }
    if (
      ch === '`' ||
      ch === '"' ||
      ch === "'" ||
      (ch === ':' && text[pos + 1] === '/' && text[pos + 2] === '/')
    ) {
      return false
    }
    if (ID_CONTINUE_RE.test(ch)) {
      if (hadWordThenSpace) {
        return false
      }
      inWord = true
    } else if (ch === ' ' || ch === '\t') {
      if (inWord) {
        hadWordThenSpace = true
        inWord = false
      }
    } else {
      inWord = false
      hadWordThenSpace = false
    }
  }
  return true
}

export function canRegexFollowPunct(ch: string): boolean {
  return REGEX_ALLOWING_PUNCT.has(ch)
}

export function canRegexFollowWord(word: string): boolean {
  return REGEX_PREFIX_KEYWORDS.has(word)
}

/**
 * Scans a single-line JS regex literal starting at `slashIndex` (handling `[...]` character classes
 * and backslash escapes) and returns the inclusive end index (including flags), or `null`.
 */
export function tryConsumeJsRegexLiteral(text: string, slashIndex: number): number | null {
  const next = text[slashIndex + 1]
  if (!next || next === '/' || next === '*' || next === '\n' || next === '\r') {
    return null
  }
  let inCharClass = false
  let index = slashIndex + 1
  while (index < text.length) {
    const ch = text[index]!
    if (ch === '\n' || ch === '\r') {
      return null
    }
    if (ch === '\\') {
      const escaped = text[index + 1]
      if (!escaped || escaped === '\n' || escaped === '\r') {
        return null
      }
      index += 2
      continue
    }
    if (inCharClass) {
      if (ch === ']') {
        inCharClass = false
      }
      index += 1
      continue
    }
    if (ch === '[') {
      inCharClass = true
      index += 1
      continue
    }
    if (ch === '/') {
      let end = index + 1
      while (end < text.length && REGEX_FLAG_RE.test(text[end]!)) {
        end += 1
      }
      return end - 1
    }
    index += 1
  }
  return null
}
