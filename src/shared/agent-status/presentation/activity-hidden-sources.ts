// Which sources the owner lists and unticked in Activity, as source keys (`repo:…`, `session:…`).

/** Coarse to fine, as the Inbox grouped: a project group, a project, a workspace, one agent session. */
export const ACTIVITY_SOURCE_LEVELS = ['group', 'project', 'workspace', 'session'] as const
export type ActivitySourceLevel = (typeof ACTIVITY_SOURCE_LEVELS)[number]
export const DEFAULT_ACTIVITY_SOURCE_LEVEL: ActivitySourceLevel = 'session'

export function normalizeActivitySourceLevel(value: unknown): ActivitySourceLevel {
  return ACTIVITY_SOURCE_LEVELS.find((level) => level === value) ?? DEFAULT_ACTIVITY_SOURCE_LEVEL
}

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
