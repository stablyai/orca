// The projects and sessions the owner unticked in Activity, as source keys (`repo:…`, `workspace:…`).

/** The most hidden sources kept; older ones fall off first. */
export const ACTIVITY_HIDDEN_SOURCES_LIMIT = 500

export function normalizeActivityHiddenSources(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return []
  }
  const keys = value.filter(
    (key): key is string => typeof key === 'string' && key !== '' && key.length <= 2048
  )
  return [...new Set(keys)].slice(-ACTIVITY_HIDDEN_SOURCES_LIMIT)
}

export function withActivitySourceShown(
  hidden: readonly string[],
  key: string,
  shown: boolean
): string[] {
  const rest = hidden.filter((held) => held !== key)
  return normalizeActivityHiddenSources(shown ? rest : [...rest, key])
}
