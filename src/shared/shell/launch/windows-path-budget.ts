export const WINDOWS_SAFE_PATH_MAX_CHARS = 30_720
// Reserve room for Orca's standard launcher prepend before the final child fit.
export const WINDOWS_APP_PATH_MAX_CHARS = WINDOWS_SAFE_PATH_MAX_CHARS - 1024
const WINDOWS_STATUS_NO_MEMORY_EXIT_CODE = 0xc0000017
const WINDOWS_STATUS_NO_MEMORY_SIGNED_EXIT_CODE = -1073741801

type EnvRecord = Readonly<Record<string, string | undefined>>
let warnedAboutPathTrimming = false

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

/** Fits oversized Windows PATH values without changing short ones. */
export function fitWindowsPathSegments(
  segments: readonly string[],
  options?: {
    maxChars?: number
    env?: EnvRecord
    lowPriorityKeys?: ReadonlySet<string>
  }
): string[] {
  const maxChars = options?.maxChars ?? WINDOWS_SAFE_PATH_MAX_CHARS
  const beforeChars = joinedLength(segments)
  if (beforeChars <= maxChars) {
    return [...segments]
  }
  const rootKey = normalizeWindowsPathSegmentKey(
    lookupEnvCaseInsensitive(options?.env, 'SystemRoot') ??
      lookupEnvCaseInsensitive(options?.env, 'WINDIR') ??
      'C:\\Windows'
  )
  const systemPrefix = rootKey.endsWith('\\') ? rootKey : `${rootKey}\\`
  const seen = new Set<string>()
  let entries: { segment: string; key: string; system: boolean }[] = []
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
    entries.push({
      segment,
      key,
      system: Boolean(rootKey) && (key === rootKey || key.startsWith(systemPrefix))
    })
  }
  let length = joinedLength(entries.map((entry) => entry.segment))
  const lowPriorityKeys = options?.lowPriorityKeys
  const original = lowPriorityKeys?.size ? [...entries] : []
  if (length > maxChars && lowPriorityKeys?.size) {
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
  if (original.length > 0) {
    const retained = new Set(entries.map((entry) => entry.key))
    for (const entry of original) {
      if (!lowPriorityKeys?.has(entry.key) || retained.has(entry.key)) {
        continue
      }
      const added = entry.segment.length + (retained.size > 0 ? 1 : 0)
      if (length + added <= maxChars) {
        retained.add(entry.key)
        length += added
      }
    }
    entries = original.filter((entry) => retained.has(entry.key))
  }
  if (!warnedAboutPathTrimming) {
    warnedAboutPathTrimming = true
    console.warn(
      `[windows-path] Shortened oversized PATH from ${beforeChars} to ${length} characters for child startup. Some tool directories may be omitted; remove unused PATH entries to retain all tools.`
    )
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
  const maxChars = options?.maxChars ?? WINDOWS_SAFE_PATH_MAX_CHARS
  let changed = false
  // Node and the Rust PTY host choose different aliases; bound every candidate.
  for (const key of Object.keys(env)) {
    const current = env[key]
    if (key.toLowerCase() !== 'path' || current === undefined || current.length <= maxChars) {
      continue
    }
    env[key] = fitWindowsPathSegments(current.split(';'), {
      maxChars,
      env,
      lowPriorityKeys: options?.lowPriorityKeys
    }).join(';')
    changed = true
  }
  return changed
}
