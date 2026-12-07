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

function toPosixPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/g, '')
}

/**
 * Returns how specifically `cwd` matches a relative `pathScope`:
 * - `0` when `pathScope` is omitted (project-wide)
 * - `> 0` (segment count) when `cwd` is inside or matches `pathScope`
 * - `-1` when `pathScope` is set and does NOT match `cwd`
 */
export function matchSecretPathScopeSpecificity(
  cwd: string | undefined,
  pathScope: string | undefined,
  projectRoots: readonly string[] = []
): number {
  const normalizedScope = normalizeSecretPathScope(pathScope)
  if (!normalizedScope) {
    return 0
  }
  if (!cwd?.trim()) {
    return -1
  }
  const cwdPosix = toPosixPath(cwd.trim())
  const scopeSegs = normalizedScope.split('/')
  const lowerScope = normalizedScope.toLowerCase()

  // Direct relative match against any known project root.
  for (const root of projectRoots) {
    if (!root?.trim()) {
      continue
    }
    const rootPosix = toPosixPath(root.trim())
    const prefix = `${rootPosix}/${normalizedScope}`
    if (
      cwdPosix === prefix ||
      cwdPosix.startsWith(`${prefix}/`) ||
      cwdPosix.toLowerCase() === prefix.toLowerCase() ||
      cwdPosix.toLowerCase().startsWith(`${prefix.toLowerCase()}/`)
    ) {
      return scopeSegs.length
    }
  }

  // Fallback for worktrees or sub-repo checkouts: match trailing path segments of `cwd`.
  const lowerCwd = cwdPosix.toLowerCase()
  if (
    lowerCwd === lowerScope ||
    lowerCwd.endsWith(`/${lowerScope}`) ||
    lowerCwd.includes(`/${lowerScope}/`)
  ) {
    return scopeSegs.length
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
