import { getProviderChecksOutcome } from '../../../source-control/checks/provider-check-summary'
import type { GitHubWorkItem } from '../../work-items/work-item-types'
import {
  resolveGitHubPRMergeState,
  type GitHubPRMergeStateKind
} from '../merge/pull-request-merge-state'

/** Display order: what waits on the viewer comes first. */
export const GITHUB_PR_LANES = [
  'your_review',
  'needs_attention',
  'ready_to_merge',
  'waiting',
  'draft',
  'other'
] as const

export type GitHubPRLane = (typeof GITHUB_PR_LANES)[number]

export type GitHubPRLaneInput = Pick<
  GitHubWorkItem,
  | 'state'
  | 'author'
  | 'reviewRequests'
  | 'viewerTeamReviewRequested'
  | 'changesRequestedBy'
  | 'reviewDecision'
  | 'mergeable'
  | 'mergeStateStatus'
  | 'checksSummary'
  | 'autoMergeEnabled'
  | 'autoMergeAllowed'
  | 'mergeQueueRequired'
>

export type GitHubPRLaneViewer = {
  /** The viewer's login on the PR's host, or null when it is not known there. */
  login: string | null
  /** The list's query is author:@me, so every PR in it is the viewer's on any host. */
  authorsAreViewer?: boolean
  /** The list's query is review-requested:@me, which also matches the viewer's team requests. */
  reviewRequestedFromViewer?: boolean
}

const AUTHOR_ATTENTION_KINDS: ReadonlySet<GitHubPRMergeStateKind> = new Set([
  'changes_requested',
  'conflicts',
  'behind',
  'mergeable_checks_failed'
])

const READY_KINDS: ReadonlySet<GitHubPRMergeStateKind> = new Set([
  'mergeable',
  'mergeable_checks_passed',
  'merge_queue'
])

function sameLogin(a: string | null | undefined, b: string): boolean {
  return a?.trim().toLowerCase() === b
}

/** Whether any requested `org/slug` team is one of the viewer's; GitHub treats both parts case-insensitively. */
export function requestsViewerTeam(
  requestedTeams: readonly string[] | undefined,
  viewerTeams: readonly string[]
): boolean {
  const teams = new Set(viewerTeams.map((team) => team.trim().toLowerCase()))
  return (requestedTeams ?? []).some((team) => teams.has(team.trim().toLowerCase()))
}

/** The author has asked every reviewer who requested changes to review again, so the next move is theirs. */
function changeRequestsReRequested(pr: GitHubPRLaneInput): boolean {
  if (!pr.changesRequestedBy?.length) {
    return false
  }
  const requested = new Set(
    (pr.reviewRequests ?? []).map((user) => user.login.trim().toLowerCase())
  )
  return pr.changesRequestedBy.every((login) => requested.has(login.trim().toLowerCase()))
}

function resolveAuthorLane(pr: GitHubPRLaneInput): GitHubPRLane {
  const { kind } = resolveGitHubPRMergeState(pr)
  const checks = getProviderChecksOutcome(pr.checksSummary)
  // The merge chip ranks a missing review above conflicts and failed checks, but those are still the author's to fix.
  if (
    (AUTHOR_ATTENTION_KINDS.has(kind) &&
      !(kind === 'changes_requested' && changeRequestsReRequested(pr))) ||
    pr.mergeable === 'CONFLICTING' ||
    pr.mergeStateStatus === 'BEHIND' ||
    checks === 'failure' ||
    checks === 'cancelled'
  ) {
    return 'needs_attention'
  }
  // Unloaded checks wait rather than claim ready; rows load them on demand.
  if (checks === undefined || checks === 'unknown' || checks === 'pending') {
    return 'waiting'
  }
  if (kind === 'blocked') {
    return 'needs_attention'
  }
  return READY_KINDS.has(kind) ? 'ready_to_merge' : 'waiting'
}

/** The one lane that says what an open PR waits on, from list-row data and who the viewer is. */
export function resolveGitHubPRLane(
  pr: GitHubPRLaneInput,
  viewer: GitHubPRLaneViewer
): GitHubPRLane {
  if (pr.state !== 'open' && pr.state !== 'draft') {
    return 'other'
  }
  const login = viewer.login?.trim().toLowerCase() || null
  if (viewer.authorsAreViewer === true || (login !== null && sameLogin(pr.author, login))) {
    return pr.state === 'draft' ? 'draft' : resolveAuthorLane(pr)
  }
  const requested =
    viewer.reviewRequestedFromViewer === true ||
    pr.viewerTeamReviewRequested === true ||
    (login !== null && (pr.reviewRequests ?? []).some((user) => sameLogin(user.login, login)))
  // A request on someone else's draft is a deliberate ask for early eyes.
  if (requested) {
    return 'your_review'
  }
  return pr.state === 'draft' ? 'draft' : 'other'
}
