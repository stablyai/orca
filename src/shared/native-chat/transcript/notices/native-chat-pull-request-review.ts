import { parseAgentJournalItemKey } from '../../../agent-session/journal/agent-session-journal-item-key'
import { PULL_REQUEST_EVENT_PRESENTATION, pullRequestKey } from './native-chat-pull-request-event'

/** A host status line about a review submitted on a pull request a chat opened or pushed to. */
export const PULL_REQUEST_REVIEW_PRESENTATION = 'pull-request-review'

/** Host lines about a chat's pull request (CI results, reviews): notes between turns, not activity. */
export function isPullRequestHostLine(presentation: string | undefined): boolean {
  return (
    presentation === PULL_REQUEST_EVENT_PRESENTATION ||
    presentation === PULL_REQUEST_REVIEW_PRESENTATION
  )
}

export type PullRequestReviewVerdict = 'approved' | 'changes_requested' | 'commented'

export type PullRequestReviewIdentity = {
  forgeHost: string
  owner: string
  repo: string
  number: number
  /** GitHub's numeric review id: unique per review, and in the review's URL. */
  reviewId: number
  verdict: PullRequestReviewVerdict
  reviewer: string
  comments: number
}

const ID_PREFIX = 'pr-review:'
const ID_PATTERN =
  /^pr-review:([^/]+)\/([^/]+)\/([^/#]+)#(\d+):(\d+):(approved|changes_requested|commented):(\d+):([A-Za-z0-9-]+(?:\[bot\])?)$/u

/** Everything a client needs to redraw the line, so it can translate it without the host. */
export function pullRequestReviewClientMessageId(review: PullRequestReviewIdentity): string {
  return `${ID_PREFIX}${pullRequestKey(review)}:${review.reviewId}:${review.verdict}:${review.comments}:${review.reviewer}`
}

export function parsePullRequestReviewItemId(itemId: string): PullRequestReviewIdentity | null {
  const identity = parseAgentJournalItemKey(itemId)
  if (identity?.provider !== 'orca') {
    return null
  }
  const match = ID_PATTERN.exec(identity.clientMessageId)
  if (!match) {
    return null
  }
  const [, forgeHost, owner, repo, number, reviewId, verdict, comments, reviewer] = match
  return {
    forgeHost: forgeHost!,
    owner: owner!,
    repo: repo!,
    number: Number(number),
    reviewId: Number(reviewId),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pattern admits only the three verdicts.
    verdict: verdict as PullRequestReviewVerdict,
    comments: Number(comments),
    reviewer: reviewer!
  }
}

export function pullRequestReviewUrl(review: PullRequestReviewIdentity): string {
  return `https://${review.forgeHost}/${review.owner}/${review.repo}/pull/${review.number}#pullrequestreview-${review.reviewId}`
}

/** The text every client shows; newer clients redraw it translated, with links, from the identity. */
export function pullRequestReviewText(review: PullRequestReviewIdentity): string {
  const verb =
    review.verdict === 'approved'
      ? 'approved'
      : review.verdict === 'changes_requested'
        ? 'requested changes on'
        : 'commented on'
  const comments =
    review.comments === 0 ? '' : ` · ${review.comments} comment${review.comments === 1 ? '' : 's'}`
  return `${review.reviewer} ${verb} ${review.repo}#${review.number}${comments}`
}
