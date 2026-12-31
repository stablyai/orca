import { isClipboardTextByteLengthOverLimit } from '../../clipboard/clipboard-text'
import { foldSearchText } from '../../locale-lowercase-index'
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
  const composedQuery = toComposedSearchQuery(foldSearchText(trimmedQuery))

  return projects.filter((project) => {
    const key = githubProjectIdentityKey(project)
    if (pinnedKeys.has(key) || recentKeys.has(key)) {
      return false
    }
    if (!trimmedQuery) {
      return true
    }
    return (
      includesComposedSearchText(foldSearchText(project.title), composedQuery) ||
      includesComposedSearchText(foldSearchText(project.owner), composedQuery) ||
      String(project.number).includes(composedQuery.lower)
    )
  })
}
