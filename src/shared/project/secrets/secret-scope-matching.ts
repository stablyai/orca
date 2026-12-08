/**
 * Pure path-scoping & classification helpers for Global / Project / Folder secrets & env vars.
 * Precedence is always: deepest matching Folder > shallower Folder > Project > Global.
 */

export const GLOBAL_SECRETS_PROJECT_ID = '__global__'

/** Normalizes a relative folder scope (e.g. `./apps/backend/` -> `apps/backend`). */
export function normalizeSecretPathScope(raw: string | undefined): string | undefined {
  if (!raw) {
    return undefined
  }
  const posix = raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+|\/+$/g, '')
  if (!posix || posix.includes('\0')) {
    return undefined
  }
  const segments = posix.split('/')
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    return undefined
  }
  return segments.join('/')
}

/**
 * Computes the binding storage key for a secret declaration.
 * Project-wide secrets keep their bare `name` for 100% backwards compatibility;
 * folder-scoped secrets use `<normalizedPathScope>::<name>` so different folders can hold
 * distinct values for the same env var (e.g. `DATABASE_URL` in `backend` vs `worker`).
 */
export function scopedSecretBindingKey(name: string, pathScope?: string): string {
  const normalized = normalizeSecretPathScope(pathScope)
  return normalized ? `${normalized}::${name}` : name
}

/** Normalizes a filesystem path to POSIX slashes with `.` and `..` segments resolved. */
export function normalizeMatchPath(p: string): string {
  const posix = p.trim().replace(/\\/g, '/')
  let prefix = ''
  let rest = posix

  if (posix.startsWith('//')) {
    const parts = posix.slice(2).split('/')
    if (parts.length >= 2 && parts[0] && parts[1]) {
      prefix = `//${parts[0]}/${parts[1]}/`
      rest = parts.slice(2).join('/')
    } else {
      prefix = '//'
      rest = posix.slice(2)
    }
  } else if (/^[A-Za-z]:(?:\/|$)/.test(posix)) {
    prefix = `${posix.slice(0, 2)}/`
    rest = posix.slice(2).replace(/^\/+/, '')
  } else if (posix.startsWith('/')) {
    prefix = '/'
    rest = posix.slice(1)
  }

  const resolved: string[] = []
  for (const seg of rest.split('/')) {
    if (!seg || seg === '.') {
      continue
    }
    if (seg === '..') {
      if (resolved.length > 0 && resolved.at(-1) !== '..') {
        resolved.pop()
      } else if (!prefix) {
        resolved.push('..')
      }
      continue
    }
    resolved.push(seg)
  }
  if (!prefix) {
    return resolved.join('/')
  }
  const joined = resolved.join('/')
  return joined ? `${prefix}${joined}` : prefix
}

/**
 * Returns how specifically `cwd` matches a relative `pathScope`:
 * - `0` when `pathScope` is omitted (project-wide)
 * - `> 0` (segment count) when `cwd` is inside or matches `pathScope` under a known root
 * - `-1` when `pathScope` is set and does NOT match `cwd`
 */
export function matchSecretPathScopeSpecificity(
  cwd: string | undefined,
  pathScope: string | undefined,
  projectRoots: readonly string[] = [],
  options?: { caseInsensitive?: boolean }
): number {
  const normalizedScope = normalizeSecretPathScope(pathScope)
  if (!normalizedScope) {
    return pathScope?.trim() ? -1 : 0
  }
  if (!cwd?.trim()) {
    return -1
  }
  const caseInsensitive =
    options?.caseInsensitive ??
    (typeof process !== 'undefined' &&
      (process.platform === 'win32' || process.platform === 'darwin'))
  const cwdNorm = normalizeMatchPath(cwd)
  const cwdCompare = caseInsensitive ? cwdNorm.toLowerCase() : cwdNorm
  const scopeSegs = normalizedScope.split('/')

  // Direct anchored containment check against each known project/worktree root.
  for (const root of projectRoots) {
    if (!root?.trim()) {
      continue
    }
    const rootNorm = normalizeMatchPath(root)
    const prefix = rootNorm.endsWith('/')
      ? `${rootNorm}${normalizedScope}`
      : `${rootNorm}/${normalizedScope}`
    const prefixCompare = caseInsensitive ? prefix.toLowerCase() : prefix
    if (cwdCompare === prefixCompare || cwdCompare.startsWith(`${prefixCompare}/`)) {
      return scopeSegs.length
    }
  }

  return -1
}

const SECRET_KEY_PATTERNS = [
  /SECRET/i,
  /TOKEN/i,
  /PASSWORD/i,
  /PASSWD/i,
  /_PWD$/i,
  /API_?KEY/i,
  /PRIVATE_?KEY/i,
  /ACCESS_?KEY/i,
  /AUTH_?KEY/i,
  /SIGNING_?KEY/i,
  /ENCRYPTION/i,
  /CREDENTIAL/i,
  /DATABASE_URL/i,
  /DB_PASS/i,
  /DB_URL/i,
  /REDIS_URL/i,
  /REDIS_PASS/i,
  /MONGO.*URI/i,
  /POSTGRES/i,
  /WEBHOOK/i,
  /JWT/i,
  /SENTRY_DSN/i,
  /STRIPE_/i,
  /TWILIO_/i,
  /OPENAI_/i,
  /ANTHROPIC_/i,
  /SENDGRID/i,
  /RESEND_/i,
  /SMTP_PASS/i,
  /AWS_SECRET/i,
  /AWS_ACCESS/i,
  /GITHUB_TOKEN/i,
  /GH_TOKEN/i,
  /CLERK_/i,
  /SUPABASE_SERVICE/i,
  /COOKIE_SECRET/i,
  /_CERT$/i,
  /_PEM$/i
]

/** Heuristic for bulk `.env` import: true when a key name likely holds a sensitive secret. */
export function isLikelySecretEnvKey(key: string): boolean {
  return SECRET_KEY_PATTERNS.some((re) => re.test(key))
}
