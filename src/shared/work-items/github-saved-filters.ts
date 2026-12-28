export const MAX_GITHUB_SAVED_FILTERS = 50
export const MAX_GITHUB_SAVED_FILTER_ID_LENGTH = 128
export const MAX_GITHUB_SAVED_FILTER_NAME_LENGTH = 80
export const MAX_GITHUB_SAVED_FILTER_QUERY_LENGTH = 1024

/** A named raw GitHub search query, such as `is:pr is:open author:@me`. */
export type GitHubSavedFilter = {
  id: string
  name: string
  query: string
}

export type GitHubSavedFilterGlobalSettings = {
  /** Named GitHub search queries listed under Saved filters in the GitHub task view. */
  githubSavedFilters: GitHubSavedFilter[]
}

export function assertCurrentGitHubSavedFilters(current: unknown, expected: unknown): void {
  if (
    expected !== undefined &&
    JSON.stringify(normalizeGitHubSavedFilters(current)) !==
      JSON.stringify(normalizeGitHubSavedFilters(expected))
  ) {
    throw new Error('github_saved_filters_changed')
  }
}

function normalizeBoundedString(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const normalized = value.trim()
  return normalized.length > 0 && normalized.length <= maxLength ? normalized : null
}

/** Drops malformed, duplicate (by id or case-insensitive name) and over-limit entries from hand-edited or older settings. */
export function normalizeGitHubSavedFilters(value: unknown): GitHubSavedFilter[] {
  if (!Array.isArray(value)) {
    return []
  }
  const normalized: GitHubSavedFilter[] = []
  const ids = new Set<string>()
  const names = new Set<string>()
  for (const candidate of value) {
    if (
      !candidate ||
      typeof candidate !== 'object' ||
      !('id' in candidate) ||
      !('name' in candidate) ||
      !('query' in candidate)
    ) {
      continue
    }
    const id = normalizeBoundedString(candidate.id, MAX_GITHUB_SAVED_FILTER_ID_LENGTH)
    const name = normalizeBoundedString(candidate.name, MAX_GITHUB_SAVED_FILTER_NAME_LENGTH)
    const query = normalizeBoundedString(candidate.query, MAX_GITHUB_SAVED_FILTER_QUERY_LENGTH)
    if (!id || !name || !query) {
      continue
    }
    const nameKey = name.toLowerCase()
    if (ids.has(id) || names.has(nameKey)) {
      continue
    }
    normalized.push({ id, name, query })
    ids.add(id)
    names.add(nameKey)
    if (normalized.length === MAX_GITHUB_SAVED_FILTERS) {
      break
    }
  }
  return normalized
}

/** Adds the filter, or replaces the one with the same id; refuses a duplicate name or a full list. */
export function upsertGitHubSavedFilter(
  filters: readonly GitHubSavedFilter[],
  filter: GitHubSavedFilter
): GitHubSavedFilter[] {
  const next = normalizeGitHubSavedFilters([filter])[0]
  if (!next) {
    throw new Error('Invalid saved GitHub filter.')
  }
  const exists = filters.some((item) => item.id === next.id)
  if (!exists && filters.length >= MAX_GITHUB_SAVED_FILTERS) {
    throw new Error('Saved GitHub filter limit reached.')
  }
  if (
    filters.some(
      (item) => item.id !== next.id && item.name.toLowerCase() === next.name.toLowerCase()
    )
  ) {
    throw new Error('A saved filter with this name already exists.')
  }
  return exists ? filters.map((item) => (item.id === next.id ? next : item)) : [...filters, next]
}

function assertUnchangedGitHubSavedFilter(
  filters: readonly GitHubSavedFilter[],
  original: GitHubSavedFilter
): void {
  const current = filters.find((item) => item.id === original.id)
  if (!current || current.name !== original.name || current.query !== original.query) {
    throw new Error('github_saved_filters_changed')
  }
}

/** Replaces a filter only if it still matches the copy the edit started from, so a stale edit cannot restore a deleted filter. */
export function replaceGitHubSavedFilter(
  filters: readonly GitHubSavedFilter[],
  original: GitHubSavedFilter,
  filter: Omit<GitHubSavedFilter, 'id'>
): GitHubSavedFilter[] {
  assertUnchangedGitHubSavedFilter(filters, original)
  return upsertGitHubSavedFilter(filters, { ...filter, id: original.id })
}

/** Removes a filter only if it still matches the copy the user chose to delete. */
export function removeGitHubSavedFilter(
  filters: readonly GitHubSavedFilter[],
  original: GitHubSavedFilter
): GitHubSavedFilter[] {
  assertUnchangedGitHubSavedFilter(filters, original)
  return filters.filter((item) => item.id !== original.id)
}
