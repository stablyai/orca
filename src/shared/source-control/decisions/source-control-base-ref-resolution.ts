import { gitRefTargetsBranchName } from '../../git/remotes/git-remote-branch-name'
import type { GitUpstreamStatus } from '../../git/status/git-status-types'
import type { HostedReviewInfo } from '../hosted-review/hosted-review-contracts'

/** The branch's PR or MR, as far as choosing a base needs it. */
export type SourceControlReviewBase = Pick<HostedReviewInfo, 'state' | 'baseRefName'> & {
  /** The remote a GitHub PR's base lives on, where the caller checks it. */
  baseRemote?: string
}

/** A workspace opened on an existing branch saves that branch as its base; nothing is ahead of itself. */
export function worktreeBaseRefForBranch(
  worktreeBaseRef: string | null | undefined,
  branch: string | null | undefined
): string | null {
  const saved = worktreeBaseRef?.trim() || null
  const shortName = (ref: string): string => ref.replace(/^refs\/heads\//, '')
  return saved && branch && shortName(saved) === shortName(branch) ? null : saved
}

/** A saved base wins; a commit pinned from a review follows that review's base instead. */
export function reviewSetsSourceControlBaseRef(input: {
  worktreeBaseRef?: string | null
  review?: SourceControlReviewBase | null
}): boolean {
  if (!input.review?.baseRefName?.trim()) {
    return false
  }
  const worktreeBaseRef = input.worktreeBaseRef?.trim()
  return worktreeBaseRef
    ? isFullGitCommitOid(worktreeBaseRef)
    : input.review.state === 'open' || input.review.state === 'draft'
}

export function resolveSourceControlBaseRef(input: {
  worktreeBaseRef?: string | null
  review?: SourceControlReviewBase | null
  repoBaseRef?: string | null
  defaultBaseRef?: string | null
}): string | null {
  const worktreeBaseRef = input.worktreeBaseRef?.trim() || null
  const reviewBaseRef = resolveReviewBaseRef(input)
  if (reviewBaseRef || (worktreeBaseRef && reviewSetsSourceControlBaseRef(input))) {
    return reviewBaseRef
  }
  return worktreeBaseRef || input.repoBaseRef?.trim() || input.defaultBaseRef?.trim() || null
}

// Upstream comparison can differ from the PR/rebase target; fall back to effectiveBaseRef when unavailable.
function resolveSourceControlCompareBaseRef(input: {
  enabled: boolean
  worktreeBaseRef?: string | null
  repoBaseRef?: string | null
  upstreamName?: string | null
  fallbackBaseRef?: string | null
}): string | null {
  if (!input.enabled) {
    return input.fallbackBaseRef?.trim() || null
  }
  const pinned = input.worktreeBaseRef?.trim() || input.repoBaseRef?.trim()
  if (pinned) {
    return pinned
  }
  return input.upstreamName?.trim() || input.fallbackBaseRef?.trim() || null
}

/** Every base Source Control shows, and the compare base it would use without the review. */
export function resolveSourceControlBaseRefs(input: {
  worktreeBaseRef?: string | null
  review?: SourceControlReviewBase | null
  repoBaseRef?: string | null
  defaultBaseRef?: string | null
  compareAgainstUpstream: boolean
  upstreamName?: string | null
}): {
  effectiveBaseRef: string | null
  compareBaseRef: string | null
  savedCompareBaseRef: string | null
  reviewSetsBaseRef: boolean
} {
  const compareWith = (fallbackBaseRef: string | null): string | null =>
    resolveSourceControlCompareBaseRef({
      ...input,
      enabled: input.compareAgainstUpstream,
      fallbackBaseRef
    })
  const effectiveBaseRef = resolveSourceControlBaseRef(input)
  return {
    effectiveBaseRef,
    compareBaseRef: compareWith(effectiveBaseRef),
    savedCompareBaseRef: compareWith(resolveSourceControlBaseRef({ ...input, review: null })),
    reviewSetsBaseRef: resolveReviewBaseRef(input) !== null
  }
}

// Wait for upstream resolution before clearing a missing base to avoid flicker.
export function shouldClearBranchCompareForMissingBase(input: {
  isFolder: boolean
  compareBaseRef: string | null
  remoteStatus: GitUpstreamStatus | undefined
}): boolean {
  if (input.isFolder || input.compareBaseRef) {
    return false
  }
  return input.remoteStatus !== undefined
}

export function resolveSourceControlPickerBaseRef(input: {
  pinnedBaseRef?: string | null
  effectiveBaseRef?: string | null
  reviewSetsBaseRef: boolean
}): string | undefined {
  const pinnedBaseRef = input.pinnedBaseRef?.trim()
  if (!pinnedBaseRef && !input.reviewSetsBaseRef) {
    return undefined
  }
  return input.effectiveBaseRef?.trim() || pinnedBaseRef
}

function isFullGitCommitOid(value: string): boolean {
  return /^[0-9a-f]{40}$/i.test(value)
}

function resolveReviewBaseRef(
  input: Parameters<typeof resolveSourceControlBaseRef>[0]
): string | null {
  return reviewSetsSourceControlBaseRef(input)
    ? resolveHostedReviewCompareBaseRef(input.review?.baseRefName, [
        input.repoBaseRef,
        input.defaultBaseRef
      ])
    : null
}

function resolveHostedReviewCompareBaseRef(
  baseRefName: string | null | undefined,
  candidates: (string | null | undefined)[]
): string | null {
  const branch = baseRefName?.trim()
  if (!branch) {
    return null
  }
  const named = candidates.find((candidate) => gitRefTargetsBranchName(candidate, branch))
  if (named) {
    return named.trim()
  }
  for (const candidate of candidates) {
    const rewritten = rewriteCompareBaseBranchFromCandidate(candidate, branch)
    if (rewritten) {
      return rewritten
    }
  }
  // Last resort, so a remote-qualified default still names the remote: default probes return bare main/master.
  return candidates.some(isBareBranchName) ? `refs/heads/${branch}` : null
}

function isBareBranchName(candidate: string | null | undefined): boolean {
  const trimmed = candidate?.trim()
  return trimmed ? !trimmed.includes('/') && !isFullGitCommitOid(trimmed) : false
}

function rewriteCompareBaseBranchFromCandidate(
  candidate: string | null | undefined,
  branch: string
): string | null {
  const trimmed = candidate?.trim()
  if (!trimmed) {
    return null
  }
  const remoteRefPrefix = 'refs/remotes/'
  if (trimmed.startsWith(remoteRefPrefix)) {
    const remoteAndBranch = trimmed.slice(remoteRefPrefix.length)
    const slashIndex = remoteAndBranch.indexOf('/')
    return slashIndex > 0
      ? `${remoteRefPrefix}${remoteAndBranch.slice(0, slashIndex)}/${branch}`
      : null
  }
  const headsRefPrefix = 'refs/heads/'
  if (trimmed.startsWith(headsRefPrefix)) {
    return `${headsRefPrefix}${branch}`
  }
  // Tags and other refs/* namespaces have no branch slot to rewrite.
  if (trimmed.startsWith('refs/')) {
    return null
  }
  const slashIndex = trimmed.indexOf('/')
  return slashIndex > 0 ? `${trimmed.slice(0, slashIndex)}/${branch}` : null
}
