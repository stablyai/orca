import type { GitHubRepositoryIdentity } from '../repositories/repository-identity'

export const GITHUB_TASK_CACHE_STATES = ['open', 'closed', 'all'] as const
export type GitHubTaskCacheState = (typeof GITHUB_TASK_CACHE_STATES)[number]

type PrefetchGitHubTasksRepoStatus = 'prefetched' | 'skipped' | 'failed'

export type PrefetchGitHubTasksRepoResult = {
  repoId?: string
  repoName?: string
  repoPath?: string
  ownerRepo: GitHubRepositoryIdentity | null
  state: GitHubTaskCacheState
  status: PrefetchGitHubTasksRepoStatus
  issueCount: number
  fetchedAt?: number
  error?: string
}

export type PrefetchGitHubTasksResult = {
  state: GitHubTaskCacheState
  prefetchedRepos: number
  skippedRepos: number
  failedRepos: number
  totalIssues: number
  repos: PrefetchGitHubTasksRepoResult[]
}
