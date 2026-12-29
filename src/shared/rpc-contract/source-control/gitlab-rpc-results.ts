import type { GetGitLabRateLimitResult } from '../../gitlab/gitlab-types'

export type GitLabRpcResults = {
  'gitlab.rateLimit': GetGitLabRateLimitResult
}
