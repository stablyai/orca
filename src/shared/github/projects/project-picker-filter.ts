import { isClipboardTextByteLengthOverLimit } from '../../clipboard/clipboard-text'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../quick-open/quick-open-path-search'
import { githubProjectIdentityKey, type GitHubProjectIdentity } from './project-identity'

export const GITHUB_PROJECT_PICKER_QUERY_MAX_BYTES = 2 * 1024

export function isGitHubProjectPickerQueryTooLarge(
  query: string,
  maxBytes = GITHUB_PROJECT_PICKER_QUERY_MAX_BYTES
): boolean {
  return isClipboardTextByteLengthOverLimit(query, maxBytes)
}

export function filterGitHubProjectPickerProjects<
  TProject extends GitHubProjectIdentity & { title: string }
>({
  projects,
  pinned,
  recent,
  query
}: {
  projects: readonly TProject[]
  pinned: readonly GitHubProjectIdentity[]
  recent: readonly GitHubProjectIdentity[]
  query: string
}): TProject[] {
  if (isGitHubProjectPickerQueryTooLarge(query)) {
    return []
  }
  const trimmedQuery = query.trim()

  const pinnedKeys = new Set(pinned.map(githubProjectIdentityKey))
  const recentKeys = new Set(recent.map(githubProjectIdentityKey))
  const composedQuery = toComposedSearchQuery(trimmedQuery)

  return projects.filter((project) => {
    const key = githubProjectIdentityKey(project)
    if (pinnedKeys.has(key) || recentKeys.has(key)) {
      return false
    }
    if (!trimmedQuery) {
      return true
    }
    return (
      includesComposedSearchText(project.title.toLowerCase(), composedQuery) ||
      includesComposedSearchText(project.owner.toLowerCase(), composedQuery) ||
      String(project.number).includes(composedQuery.lower)
    )
  })
}
