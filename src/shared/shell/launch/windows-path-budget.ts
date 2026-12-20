export const WINDOWS_SAFE_PATH_MAX_CHARS = 30_720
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
  if (joinedLength(segments) <= maxChars) {
    return [...segments]
  }
  const rootKey = normalizeWindowsPathSegmentKey(
    lookupEnvCaseInsensitive(options?.env, 'SystemRoot') ??
      lookupEnvCaseInsensitive(options?.env, 'WINDIR') ??
      'C:\\Windows'
  )
  const systemPrefix = rootKey.endsWith('\\') ? rootKey : `${rootKey}\\`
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
    entries.push({
      segment,
      key,
      system: Boolean(rootKey) && (key === rootKey || key.startsWith(systemPrefix))
    })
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
  let beforeChars = 0
  let afterChars = 0
  // Node and the Rust PTY host choose different aliases; bound every candidate.
  for (const key of Object.keys(env)) {
    const current = env[key]
    if (key.toLowerCase() !== 'path' || current === undefined || current.length <= maxChars) {
      continue
    }
    beforeChars = Math.max(beforeChars, current.length)
    env[key] = fitWindowsPathSegments(current.split(';'), {
      maxChars,
      env,
      lowPriorityKeys: options?.lowPriorityKeys
    }).join(';')
    afterChars = Math.max(afterChars, env[key]!.length)
    changed = true
  }
  if (changed && !warnedAboutPathTrimming) {
    warnedAboutPathTrimming = true
    console.warn(
      `[windows-path] Shortened oversized PATH from ${beforeChars} to ${afterChars} characters for child startup. Some tool directories may be omitted; remove unused PATH entries to retain all tools.`
    )
  }
  return changed
}
