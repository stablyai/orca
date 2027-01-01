const MIN_IDENTIFIER_LENGTH = 3
const MAX_IDENTIFIER_LENGTH = 64

const EXCLUDED_DIRECTORIES = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'dist',
  'build',
  'out',
  'target',
  '.venv',
  'venv',
  '__pycache__',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  '.idea',
  '.vscode',
  'coverage',
  'vendor',
  '.pnpm',
  'pods',
  'deriveddata'
])

const SENSITIVE_BASENAMES = new Set([
  '.env',
  '.npmrc',
  '.netrc',
  '.pypirc',
  '.dockercfg',
  '.htpasswd',
  'auth.json',
  'credentials.json',
  'secrets.json',
  'master.key',
  'shadow',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'cargo.lock',
  'gemfile.lock',
  'poetry.lock',
  'uv.lock',
  'composer.lock'
])

const SENSITIVE_OR_BINARY_EXTENSIONS = new Set([
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.jks',
  '.keystore',
  '.crt',
  '.cer',
  '.der',
  '.p8',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.svg',
  '.pdf',
  '.zip',
  '.tar',
  '.gz',
  '.tgz',
  '.bz2',
  '.xz',
  '.7z',
  '.rar',
  '.wasm',
  '.node',
  '.so',
  '.dylib',
  '.dll',
  '.exe',
  '.bin',
  '.dat',
  '.db',
  '.sqlite',
  '.sqlite3',
  '.mp3',
  '.mp4',
  '.wav',
  '.ogg',
  '.flac',
  '.mov',
  '.avi',
  '.ttf',
  '.otf',
  '.woff',
  '.woff2',
  '.eot',
  '.class',
  '.jar',
  '.pyc',
  '.o',
  '.a',
  '.lib',
  '.lock',
  '.map'
])

const LANGUAGE_KEYWORDS = new Set([
  'abstract',
  'as',
  'async',
  'await',
  'bool',
  'boolean',
  'break',
  'case',
  'catch',
  'char',
  'class',
  'const',
  'constructor',
  'continue',
  'debugger',
  'declare',
  'default',
  'defer',
  'delete',
  'do',
  'double',
  'elif',
  'else',
  'enum',
  'export',
  'extends',
  'extern',
  'false',
  'final',
  'finally',
  'float',
  'for',
  'from',
  'func',
  'function',
  'global',
  'goto',
  'hasownproperty',
  'if',
  'impl',
  'implements',
  'import',
  'in',
  'include',
  'inline',
  'instanceof',
  'int',
  'interface',
  'internal',
  'is',
  'keyof',
  'lambda',
  'let',
  'long',
  'match',
  'module',
  'mut',
  'namespace',
  'never',
  'new',
  'nil',
  'none',
  'null',
  'nullptr',
  'number',
  'object',
  'override',
  'package',
  'pass',
  'private',
  'protected',
  'prototype',
  'pub',
  'public',
  'raise',
  'readonly',
  'ref',
  'return',
  'self',
  'short',
  'signed',
  'sizeof',
  'static',
  'string',
  'struct',
  'super',
  'switch',
  'symbol',
  'template',
  'this',
  'throw',
  'throws',
  'tostring',
  'trait',
  'true',
  'try',
  'type',
  'typedef',
  'typeof',
  'undefined',
  'union',
  'unknown',
  'unsigned',
  'unsafe',
  'use',
  'using',
  'valueof',
  'var',
  'virtual',
  'void',
  'volatile',
  'where',
  'while',
  'with',
  'yield'
])

const PEM_BLOCK_RE = /-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----/g
const URL_RE = /\bhttps?:\/\/[^\s'"`<>()]+/gi
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const JWT_RE = /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}(?:\.[A-Za-z0-9_-]{6,})?\b/g
const CREDENTIAL_TOKEN_RE =
  /\b(?:(?:sk|pk|rk)[-_][A-Za-z0-9_-]{8,}|(?:ghp|gho|ghu|ghs|ghr|github_pat|glpat|npm|hf)[_-][A-Za-z0-9_-]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,})\b/g

const SECRET_PREFIX_RE =
  /^(?:sk[-_]|pk[-_]|rk[-_]|ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|glpat[-_]|xox[baprs]-|akia|asia|aiza|eyj|npm_|hf_|ssh-)/i
const PURE_HEX_RE = /^(?:0x)?[0-9a-f]{8,}$/i

const CODE_IDENT_RE = /\b[A-Za-z][A-Za-z0-9_]{2,63}\b/g
const KEBAB_IDENT_RE = /(?<![A-Za-z0-9_/.-])[a-z][a-z0-9]*(?:-[a-z0-9]+)+(?![A-Za-z0-9_/.-])/g

function stripSensitivePatterns(text: string): string {
  return text
    .replace(PEM_BLOCK_RE, ' ')
    .replace(URL_RE, ' ')
    .replace(EMAIL_RE, ' ')
    .replace(UUID_RE, ' ')
    .replace(JWT_RE, ' ')
    .replace(CREDENTIAL_TOKEN_RE, ' ')
}

export function isExcludedDirectoryName(name: string): boolean {
  return EXCLUDED_DIRECTORIES.has(name.toLowerCase())
}

/** Rejects secret/credential files, binaries, lockfiles, and ignored build/vendor directories. */
export function isSensitiveOrExcludedPath(relativePath: string): boolean {
  const normalized = relativePath.replaceAll('\\', '/').replace(/^\.\//, '')
  if (!normalized) {
    return true
  }
  const segments = normalized.split('/').filter(Boolean)
  if (segments.length === 0) {
    return true
  }
  for (let index = 0; index < segments.length - 1; index += 1) {
    if (isExcludedDirectoryName(segments[index]!)) {
      return true
    }
  }
  const base = segments.at(-1)!.toLowerCase()
  if (
    SENSITIVE_BASENAMES.has(base) ||
    base.startsWith('.env.') ||
    base.startsWith('id_rsa') ||
    base.startsWith('id_ed25519') ||
    base.startsWith('id_ecdsa') ||
    base.startsWith('id_dsa') ||
    base.startsWith('vault.') ||
    base.endsWith('.min.js') ||
    base.endsWith('.min.css') ||
    base.includes('secret') ||
    base.includes('credential')
  ) {
    return true
  }
  const dot = base.lastIndexOf('.')
  return dot > 0 && SENSITIVE_OR_BINARY_EXTENSIONS.has(base.slice(dot))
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
  // Reject long mixed-case-and-digit segments that look like random tokens rather than code words.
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
  if (LANGUAGE_KEYWORDS.has(token.toLowerCase()) || looksHighEntropyOrTokenLike(token)) {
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

/** Extracts compound technical identifiers from bounded source text, never secrets or keywords. */
export function extractWorkspaceIdentifiers(text: string): Map<string, number> {
  const counts = new Map<string, number>()
  if (!text) {
    return counts
  }
  collectIdentifiersFromSanitizedText(stripSensitivePatterns(text), counts)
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
