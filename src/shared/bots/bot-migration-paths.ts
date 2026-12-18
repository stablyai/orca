// Safe relative path classification and git remote canonicalization for bot computer moves.

export const BOT_MIGRATION_MAX_PATH_DEPTH = 16

export type BotHomeMigrationPathVerdict =
  | { kind: 'allow'; normalizedPath: string }
  | { kind: 'skip-regenerated'; reason: string }
  | { kind: 'reject-unsafe'; reason: string }

const REGENERATED_ROOT_ENTRIES = new Set([
  'AGENTS.md',
  'CLAUDE.md',
  'bot.json',
  '.DS_Store',
  'Thumbs.db',
  'desktop.ini'
])

const REGENERATED_TOP_DIRS = new Set(['.orca', '.agents', '.claude'])

const UNSAFE_DOTFILE_CREDENTIAL_NAMES = new Set([
  '.npmrc',
  '.netrc',
  '.pypirc',
  '.yarnrc',
  '.yarnrc.yml',
  '.dockercfg',
  '.git-credentials',
  '.bashrc',
  '.zshrc',
  '.profile',
  '.bash_profile',
  '.zprofile'
])

const UNSAFE_CREDENTIAL_DIRS = new Set(['.ssh', '.aws', '.gnupg', '.kube', '.docker', '.config'])

const SETUP_SCRIPT_EXTENSIONS = [
  '.sh',
  '.bash',
  '.zsh',
  '.ps1',
  '.psm1',
  '.bat',
  '.cmd',
  '.command'
]
const KEY_MATERIAL_EXTENSIONS = ['.pem', '.key', '.p12', '.pfx', '.kdbx']

function hasUnsafeControlOrDrive(raw: string): boolean {
  if (!raw || raw.includes('\0') || raw.includes('\\')) {
    return true
  }
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) {
      return true
    }
  }
  if (raw.startsWith('/') || raw.startsWith('~') || /^[A-Za-z]:/.test(raw)) {
    return true
  }
  return false
}

/** Classifies a bot-home relative path as transferable, host-regenerated, or unsafe/rejected. */
export function classifyBotHomeMigrationPath(rawRelPath: string): BotHomeMigrationPathVerdict {
  if (hasUnsafeControlOrDrive(rawRelPath)) {
    return { kind: 'reject-unsafe', reason: `Unsafe relative path "${rawRelPath}".` }
  }
  const segments = rawRelPath.split('/')
  if (
    segments.length === 0 ||
    segments.length > BOT_MIGRATION_MAX_PATH_DEPTH ||
    segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..')
  ) {
    return {
      kind: 'reject-unsafe',
      reason: `Path traversal or invalid segment in "${rawRelPath}".`
    }
  }

  const normalized = segments.join('/')
  const [topSegment, ...rest] = segments
  const baseName = segments.at(-1)!
  const lowerBase = baseName.toLowerCase()

  if (rest.length === 0 && REGENERATED_ROOT_ENTRIES.has(baseName)) {
    return { kind: 'skip-regenerated', reason: `Regenerated on destination: ${baseName}` }
  }
  if (REGENERATED_TOP_DIRS.has(topSegment)) {
    return { kind: 'skip-regenerated', reason: `Host-managed folder: ${topSegment}/` }
  }

  if (
    segments.some((segment) => UNSAFE_CREDENTIAL_DIRS.has(segment)) ||
    UNSAFE_DOTFILE_CREDENTIAL_NAMES.has(lowerBase) ||
    /^\.env(\..+)?$/i.test(baseName) ||
    KEY_MATERIAL_EXTENSIONS.some((ext) => lowerBase.endsWith(ext)) ||
    /^id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$/i.test(baseName) ||
    /(^|[-_.])(credentials?|secrets?|token)\.json$/i.test(lowerBase)
  ) {
    return {
      kind: 'reject-unsafe',
      reason: `Hidden credential or key material is refused: "${normalized}".`
    }
  }

  if (
    SETUP_SCRIPT_EXTENSIONS.some((ext) => lowerBase.endsWith(ext)) ||
    (/^(setup|install|bootstrap|init)\./i.test(lowerBase) && rest.length === 0)
  ) {
    return { kind: 'reject-unsafe', reason: `Setup or shell script is refused: "${normalized}".` }
  }

  if (/\.(sqlite|db)-(wal|shm)$/i.test(lowerBase)) {
    return { kind: 'reject-unsafe', reason: `SQLite sidecar file is refused: "${normalized}".` }
  }

  return { kind: 'allow', normalizedPath: normalized }
}

const CASE_INSENSITIVE_GIT_HOSTS = new Set(['github.com', 'gitlab.com', 'bitbucket.org'])

/** Normalizes a git remote URL into a canonical host/owner/repo identity for safe cross-host matching. */
export function normalizeBotRepoRemoteIdentity(
  remoteUrl: string | null | undefined
): string | null {
  if (!remoteUrl) {
    return null
  }
  const trimmed = remoteUrl.trim()
  if (!trimmed) {
    return null
  }
  const scpMatch = /^[^@]+@([^:/]+):(.+?)(?:\.git)?\/?$/i.exec(trimmed)
  if (scpMatch) {
    const host = scpMatch[1].toLowerCase()
    const repoPath = scpMatch[2].replace(/^\/+/, '')
    return `${host}/${CASE_INSENSITIVE_GIT_HOSTS.has(host) ? repoPath.toLowerCase() : repoPath}`
  }
  try {
    const parsed = new URL(trimmed)
    if (!parsed.hostname) {
      return null
    }
    const hostname = parsed.hostname.toLowerCase()
    const defaultPort =
      (parsed.protocol === 'https:' && parsed.port === '443') ||
      (parsed.protocol === 'http:' && parsed.port === '80') ||
      (parsed.protocol === 'ssh:' && parsed.port === '22')
    const host = parsed.port && !defaultPort ? `${hostname}:${parsed.port}` : hostname
    const rawPath = parsed.pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '')
    const cleanPath = CASE_INSENSITIVE_GIT_HOSTS.has(hostname) ? rawPath.toLowerCase() : rawPath
    return cleanPath ? `${host}/${cleanPath}` : host
  } catch {
    return null
  }
}
