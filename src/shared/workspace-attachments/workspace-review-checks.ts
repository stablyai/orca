import type { CheckStatus, ProviderCheckSummary } from '../github/pull-requests/pull-request-types'
import type { HostedReviewState } from '../source-control/hosted-review/hosted-review-contracts'
import {
  resolveProviderCheckState,
  getProviderChecksOutcome
} from '../source-control/checks/provider-check-summary'
import type { WorkspaceAttachment } from '../worktree/types'
import {
  getWorkspaceAttachmentKey,
  getWorkspaceAttachmentUrlScope,
  normalizeWorkspaceAttachments
} from './workspace-attachment-normalization'

export type WorkspaceReviewCheckDetails = {
  stale?: boolean
  review?: {
    provider: string
    number: number
    url?: string
    state?: HostedReviewState
    status?: CheckStatus
    checksSummary?: ProviderCheckSummary
  }
}

export type WorkspaceReviewChecksSummary = Omit<ProviderCheckSummary, 'state'> & {
  state: ProviderCheckSummary['state'] | 'unknown'
  reviewState?: HostedReviewState
  known: number
  unknown: number
  stale: number
}

const EMPTY_REVIEW_CHECKS_SUMMARY: WorkspaceReviewChecksSummary = Object.freeze({
  state: 'none',
  total: 0,
  known: 0,
  unknown: 0,
  stale: 0,
  passed: 0,
  failed: 0,
  cancelled: 0,
  pending: 0,
  neutral: 0
})

export function summarizeWorkspaceReviewChecks(
  attachments: readonly WorkspaceAttachment[],
  details: Readonly<Record<string, WorkspaceReviewCheckDetails | undefined>>
): WorkspaceReviewChecksSummary {
  if (attachments.length === 0) {
    return EMPTY_REVIEW_CHECKS_SUMMARY
  }
  const normalized = normalizeWorkspaceAttachments(attachments)
  let reviewCount = 0
  for (const item of normalized) {
    if (item.type !== 'issue') {
      reviewCount += 1
    }
  }
  if (reviewCount === 0) {
    return EMPTY_REVIEW_CHECKS_SUMMARY
  }
  const summary: WorkspaceReviewChecksSummary = {
    state: 'none',
    total: reviewCount,
    known: 0,
    unknown: 0,
    stale: 0,
    passed: 0,
    failed: 0,
    cancelled: 0,
    pending: 0,
    neutral: 0
  }
  const reviewStates = new Set<HostedReviewState | undefined>()
  for (const item of normalized) {
    if (item.type === 'issue') {
      continue
    }
    const detail = details[getWorkspaceAttachmentKey(item)]
    const review = detail?.review
    const matches =
      review &&
      review.provider === item.provider &&
      review.number === item.number &&
      (!item.url ||
        (review.url &&
          getWorkspaceAttachmentUrlScope(item) ===
            getWorkspaceAttachmentUrlScope({ ...item, url: review.url })))
    reviewStates.add(matches ? review.state : undefined)
    if (matches && detail?.stale) {
      summary.stale += 1
    }
    if (!matches || !review.status) {
      summary.unknown += 1
      continue
    }
    summary.known += 1
    const outcome = getProviderChecksOutcome(review.checksSummary, review.status)
    if (outcome === 'cancelled') {
      summary.failed += 1
      summary.cancelled = (summary.cancelled ?? 0) + 1
    } else if (outcome === 'failure') {
      summary.failed += 1
    } else if (outcome === 'pending') {
      summary.pending += 1
    } else if (outcome === 'success') {
      summary.passed += 1
    } else {
      summary.neutral += 1
    }
  }
  if (reviewStates.size === 1) {
    summary.reviewState = reviewStates.values().next().value
  } else if (
    reviewStates.has('open') ||
    (reviewStates.has('draft') && reviewStates.has(undefined))
  ) {
    // An unloaded review could be the open one, so a draft beside it stays 'open'.
    summary.reviewState = 'open'
  } else if (!reviewStates.has(undefined)) {
    summary.reviewState = reviewStates.has('draft') ? 'draft' : 'closed'
  }
  const state = resolveProviderCheckState(summary)
  const outcome = getProviderChecksOutcome({ ...summary, state })
  // Missing or stale reviews cannot certify the workspace green; known failures still count.
  summary.state =
    outcome !== 'failure' && outcome !== 'pending' && (summary.unknown > 0 || summary.stale > 0)
      ? 'unknown'
      : state
  return summary
}
