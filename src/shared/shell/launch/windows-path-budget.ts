export const WINDOWS_SAFE_PATH_MAX_CHARS = 30_720
export const WINDOWS_PRUNE_NONEXISTENT_THRESHOLD_CHARS = 24_576
export const WINDOWS_STATUS_NO_MEMORY_EXIT_CODE = 0xc0000017
export const WINDOWS_STATUS_NO_MEMORY_SIGNED_EXIT_CODE = -1073741801

type EnvRecord = Readonly<Record<string, string | undefined>>

export function isWindowsNoMemoryExitCode(code: number | null | undefined): boolean {
  return (
    code === WINDOWS_STATUS_NO_MEMORY_EXIT_CODE ||
    code === WINDOWS_STATUS_NO_MEMORY_SIGNED_EXIT_CODE
  )
}

export function firstWindowsPathKey(env: EnvRecord | undefined): string | undefined {
  if (!env) {
    return undefined
  }
  // Windows children inherit the first ASCII-sorted alias (e.g. `PATH` before `Path`).
  let winner: string | undefined
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === 'path' && typeof env[key] === 'string') {
      if (winner === undefined || key < winner) {
        winner = key
      }
    }
  }
  return winner
}

export function windowsPathLength(env: EnvRecord | undefined): number | null {
  const pathKey = firstWindowsPathKey(env)
  return pathKey ? (env?.[pathKey]?.length ?? null) : null
}

function unquoteSegment(segment: string): string {
  return segment
    .trim()
    .replace(/^"(.*)"$/, '$1')
    .trim()
}

export function normalizeWindowsPathSegmentKey(segment: string): string {
  const normalized = unquoteSegment(segment).replace(/\//g, '\\')
  if (!normalized) {
    return ''
  }
  const stripped = normalized.replace(/\\+$/, '')
  if (!stripped) {
    // Preserve root-relative `\` (or `/`) as a distinct non-empty key.
    return '\\'
  }
  // Preserve a root separator only when present: `C:` is drive-relative, unlike `C:\`.
  return (
    /^[a-z]:$/i.test(stripped) && stripped !== normalized ? `${stripped}\\` : stripped
  ).toLowerCase()
}

function lookupEnvCaseInsensitive(env: EnvRecord | undefined, name: string): string | undefined {
  if (!env) {
    return undefined
  }
  const lower = name.toLowerCase()
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === lower && typeof env[key] === 'string' && env[key]) {
      return env[key]
    }
  }
  return undefined
}

export function isWindowsSystemPathSegment(segment: string, env?: EnvRecord): boolean {
  const systemRoot =
    lookupEnvCaseInsensitive(env, 'SystemRoot') ??
    lookupEnvCaseInsensitive(env, 'WINDIR') ??
    'C:\\Windows'
  const rootKey = normalizeWindowsPathSegmentKey(systemRoot)
  if (!rootKey) {
    return false
  }
  const key = normalizeWindowsPathSegmentKey(segment)
  const prefix = rootKey.endsWith('\\') ? rootKey : `${rootKey}\\`
  return key === rootKey || key.startsWith(prefix)
}

function joinedLength(segments: readonly string[]): number {
  let total = 0
  for (const segment of segments) {
    total += segment.length
  }
  return segments.length > 1 ? total + segments.length - 1 : total
}

function dropMatchingFromTail(
  entries: { segment: string; key: string; system: boolean }[],
  maxChars: number,
  predicate: (entry: { segment: string; key: string; system: boolean }) => boolean
): number {
  let length = joinedLength(entries.map((entry) => entry.segment))
  for (let i = entries.length - 1; i >= 0 && length > maxChars; i--) {
    const entry = entries[i]
    if (!entry || !predicate(entry)) {
      continue
    }
    length -= entries.length > 1 ? entry.segment.length + 1 : entry.segment.length
    entries.splice(i, 1)
  }
  return length
}

/** Deduplicates Windows PATH segments and keeps the joined string within Windows' loader limit. */
export function fitWindowsPathSegments(
  segments: readonly string[],
  options?: {
    maxChars?: number
    env?: EnvRecord
    lowPriorityKeys?: ReadonlySet<string>
  }
): string[] {
  const maxChars = options?.maxChars ?? WINDOWS_SAFE_PATH_MAX_CHARS
  const seen = new Set<string>()
  const entries: { segment: string; key: string; system: boolean }[] = []
  for (const raw of segments) {
    const segment = raw.trim()
    if (!segment) {
      continue
    }
    const key = normalizeWindowsPathSegmentKey(segment)
    if (!key || seen.has(key)) {
      continue
    }
    seen.add(key)
    entries.push({ segment, key, system: isWindowsSystemPathSegment(segment, options?.env) })
  }
  let length = joinedLength(entries.map((entry) => entry.segment))
  if (length <= maxChars) {
    return entries.map((entry) => entry.segment)
  }
  if (options?.lowPriorityKeys && options.lowPriorityKeys.size > 0) {
    const lowPriorityKeys = options.lowPriorityKeys
    length = dropMatchingFromTail(
      entries,
      maxChars,
      (entry) => !entry.system && lowPriorityKeys.has(entry.key)
    )
  }
  if (length > maxChars) {
    length = dropMatchingFromTail(entries, maxChars, (entry) => !entry.system)
  }
  if (length > maxChars) {
    length = dropMatchingFromTail(entries, maxChars, () => true)
  }
  if (entries.length === 1 && entries[0].segment.length > maxChars) {
    return []
  }
  return entries.map((entry) => entry.segment)
}

export function boundWindowsPathEnv(
  env: Record<string, string | undefined>,
  options?: {
    platform?: NodeJS.Platform
    maxChars?: number
    lowPriorityKeys?: ReadonlySet<string>
  }
): boolean {
  if ((options?.platform ?? process.platform) !== 'win32') {
    return false
  }
  const pathKey = firstWindowsPathKey(env)
  if (!pathKey) {
    return false
  }
  const current = env[pathKey]
  const maxChars = options?.maxChars ?? WINDOWS_SAFE_PATH_MAX_CHARS
  if (current === undefined || current.length <= maxChars) {
    return false
  }
  env[pathKey] = fitWindowsPathSegments(current.split(';'), {
    maxChars,
    env,
    lowPriorityKeys: options?.lowPriorityKeys
  }).join(';')
  return true
}
