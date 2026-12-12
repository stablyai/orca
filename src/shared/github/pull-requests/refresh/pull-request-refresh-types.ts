import type { RepoKind } from '../../../repository/repo-types'
import type { CheckStatus, PRInfo, PRMergeableState, PRState } from '../pull-request-types'

/** Classified failures drive stable empty-state copy. Auth/permission/repo_unavailable/gh_unavailable make existing-review lookup impossible and must hide Create. */
export type PRRefreshErrorType =
  | 'rate_limited'
  | 'auth'
  | 'network'
  | 'permission'
  | 'repo_unavailable'
  | 'gh_unavailable'
  | 'server_error'
  | 'unknown'

export type PRRefreshOutcome = (
  | { kind: 'found'; pr: PRInfo; fetchedAt: number }
  | { kind: 'no-pr'; fetchedAt: number; rejectedPRUrls?: string[] }
  | {
      kind: 'upstream-error'
      errorType: PRRefreshErrorType
      message: string
      fetchedAt: number
      // Shared schedule: nextAutoRetryAt is main’s earliest automatic retry; retryDisabledUntil gates manual retry only for rate limits.
      nextAutoRetryAt?: number
      retryDisabledUntil?: number
    }
) & { revalidation?: { retryAfterMs: number } }

export type PRRevalidationOnly = { revalidation: { invalidated: true; retryAfterMs: number } }
export type PRSnapshotReply = PRRefreshOutcome | PRRevalidationOnly

export function isPRRevalidationOnly(value: unknown): value is PRRevalidationOnly {
  if (!value || typeof value !== 'object' || 'kind' in value || !('revalidation' in value)) {
    return false
  }
  const receipt = value.revalidation
  return (
    !!receipt &&
    typeof receipt === 'object' &&
    'invalidated' in receipt &&
    receipt.invalidated === true &&
    'retryAfterMs' in receipt &&
    typeof receipt.retryAfterMs === 'number' &&
    Number.isFinite(receipt.retryAfterMs) &&
    receipt.retryAfterMs >= 0
  )
}

/** `watch` is host-only: a background read for a chat's CI lines, never sent by a client. */
export type GitHubPRRefreshReason = 'visible' | 'active' | 'post-push' | 'manual' | 'swr' | 'watch'

export const PR_REFRESH_BACKEND_READY = 'gh:prRefreshBackendReady'
export const PR_REFRESH_BACKEND_INCARNATION = 'gh:prRefreshBackendIncarnation'

export type GitHubPRRefreshEnqueueResult =
  | { kind: 'queued' }
  | { kind: 'skipped'; skippedReason: 'validation-denied' | 'validation-backoff' }
  | { kind: 'fallback' }

export type GitHubPRRefreshAlias = {
  cacheKey: string
  repoId?: string
  repoPath: string
  branch: string
  worktreeId?: string
  connectionId?: string | null
  executionHostId?: string | null
  linkedPRNumber?: number | null
  /** Saved URL of the linked PR; names its repository when no git remote does. */
  linkedPRUrl?: string
  fallbackPRNumber?: number | null
  fallbackPRSource?: 'explicit' | 'pr-cache' | 'hosted-review' | null
  // Carry request-time HEAD so merged PR containment can confirm divergence before consumers clear durable links.
  currentHeadOid?: string | null
}

export type GitHubPRRefreshCandidate = GitHubPRRefreshAlias & {
  repoKind: RepoKind
  repoId: string
  isBare?: boolean
  isArchived?: boolean
  connectionId?: string | null
  executionHostId?: string | null
  connectionState?: 'connected' | 'disconnected' | 'unknown'
  isSelected?: boolean
  cachedHeadOid?: string | null
  cachedFetchedAt?: number | null
  cachedHasPR?: boolean | null
  cachedPRState?: PRState | null
  cachedChecksStatus?: CheckStatus | null
  cachedMergeable?: PRMergeableState | null
  cachedMergeStateStatus?: string | null
  localGitOptions?: {
    wslDistro?: string
  }
}

export type GitHubPRRefreshSkippedReason =
  | 'fresh'
  | 'not-git'
  | 'bare'
  | 'archived'
  | 'disconnected'
  /** The workspace's WSL host is off; a poll never starts its distro. */
  | 'host-off'
  | 'remote'
  | 'rate-limit'
  | 'capacity'

type GitHubPRRefreshEventBase = {
  sequence: number
  reason: GitHubPRRefreshReason
  aliases: GitHubPRRefreshAlias[]
  requestStartedAt?: number
}

export type GitHubPRRefreshEvent =
  | (GitHubPRRefreshEventBase & {
      outcome: PRRefreshOutcome
      status?: never
      pausedUntil?: never
      skippedReason?: never
    })
  | (GitHubPRRefreshEventBase & {
      status: 'queued' | 'in-flight'
      outcome?: never
      pausedUntil?: never
      skippedReason?: never
    })
  | (GitHubPRRefreshEventBase & {
      status: 'paused'
      pausedUntil: number
      skippedReason: 'rate-limit'
      outcome?: never
    })
  | (GitHubPRRefreshEventBase & {
      status: 'skipped'
      skippedReason: GitHubPRRefreshSkippedReason
      outcome?: never
      pausedUntil?: never
    })
