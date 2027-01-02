import type {
  CheckStatus,
  PRMergeableState,
  PRReviewDecision
} from '../../github/pull-requests/pull-request-types'

export type GiteaPRMergeStateInput = {
  state: 'open' | 'closed' | 'merged' | 'draft'
  status: CheckStatus
  mergeable?: PRMergeableState
  reviewDecision?: PRReviewDecision | null
}

export type GiteaPRMergeStateKind =
  | 'merged'
  | 'closed'
  | 'draft'
  | 'conflicts'
  | 'changes_requested'
  | 'review_required'
  | 'checking'
  | 'mergeable_checks_failed'
  | 'mergeable_checks_pending'
  | 'mergeable'

const MERGEABLE_KINDS: ReadonlySet<GiteaPRMergeStateKind> = new Set([
  'mergeable_checks_failed',
  'mergeable_checks_pending',
  'mergeable'
])

function resolveMergeStateKind(review: GiteaPRMergeStateInput): GiteaPRMergeStateKind {
  if (review.state === 'merged' || review.state === 'closed' || review.state === 'draft') {
    return review.state
  }
  if (review.mergeable === 'CONFLICTING') {
    return 'conflicts'
  }
  if (review.reviewDecision === 'CHANGES_REQUESTED') {
    return 'changes_requested'
  }
  if (review.reviewDecision === 'REVIEW_REQUIRED') {
    return 'review_required'
  }
  if (review.mergeable !== 'MERGEABLE') {
    return 'checking'
  }
  if (review.status === 'failure') {
    return 'mergeable_checks_failed'
  }
  return review.status === 'pending' ? 'mergeable_checks_pending' : 'mergeable'
}

export function resolveGiteaPRMergeState(review: GiteaPRMergeStateInput): {
  kind: GiteaPRMergeStateKind
  directMergeAvailable: boolean
} {
  const kind = resolveMergeStateKind(review)
  return { kind, directMergeAvailable: MERGEABLE_KINDS.has(kind) }
}
