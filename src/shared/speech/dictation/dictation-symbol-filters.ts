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

export const VOCABULARY_LANGUAGE_KEYWORDS = new Set([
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
