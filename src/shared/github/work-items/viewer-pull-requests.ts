import type { ParsedTaskQuery } from '../../work-items/task-query'
import { canGroupSearchText } from './search-text-grouping'
import type { GitHubWorkItem } from './work-item-types'

export const VIEWER_PULL_REQUEST_QUERY_REQUIRED_MESSAGE =
  'All of GitHub lists only pull requests you authored or were asked to review.'

export const GITHUB_VIEWER_PULL_REQUESTS_UPDATE_REQUIRED_MESSAGE =
  'Searching all of GitHub on this server requires a newer Orca server.'

function isViewerLogin(login: string | null | undefined): boolean {
  return login?.trim().toLowerCase() === '@me'
}

/** A search without repo: qualifiers stays bounded only when it is anchored on the signed-in user
 *  and its free text groups, so a typed OR cannot split off a branch without the anchor. */
export function isViewerPullRequestQuery(query: ParsedTaskQuery): boolean {
  if (query.scope === 'issue' || !canGroupSearchText(query.freeText)) {
    return false
  }
  const onlyViewerAuthor = query.authors.length === 1 && isViewerLogin(query.authors[0])
  return onlyViewerAuthor || isViewerLogin(query.reviewRequested)
}

export type ListViewerPullRequestsArgs = {
  repoPath: string
  repoId?: string
  query: string
  limit?: number
  page?: number
  noCache?: boolean
  /** A Tasks Refresh or search: a user act that may start the distro. */
  wakeWslDistro?: boolean
}

export type ViewerPullRequestsResult = {
  /** GitHub host the search ran on; null when the project has no GitHub source. */
  host: string | null
  items: Omit<GitHubWorkItem, 'repoId'>[]
}
