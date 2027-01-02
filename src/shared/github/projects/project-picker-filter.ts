import { isClipboardTextByteLengthOverLimit } from '../../clipboard/clipboard-text'
import { foldSearchText } from '../../locale-lowercase-index'
import { includesComposedSearchText, toSearchWords } from '../../quick-open/quick-open-path-search'
import { githubProjectIdentityKey, type GitHubProjectIdentity } from './project-identity'

const GITHUB_PROJECT_PICKER_QUERY_MAX_BYTES = 2 * 1024

function isGitHubProjectPickerQueryTooLarge(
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

  const pinnedKeys = new Set(pinned.map(githubProjectIdentityKey))
  const recentKeys = new Set(recent.map(githubProjectIdentityKey))
  const words = toSearchWords(query)

  return projects.filter((project) => {
    const key = githubProjectIdentityKey(project)
    if (pinnedKeys.has(key) || recentKeys.has(key)) {
      return false
    }
    if (words.length === 0) {
      return true
    }
    const title = foldSearchText(project.title)
    const owner = foldSearchText(project.owner)
    const number = `#${project.number}`
    return words.every(
      (word) =>
        includesComposedSearchText(title, word) ||
        includesComposedSearchText(owner, word) ||
        number.includes(word.lower)
    )
  })
}
