export const GITHUB_PR_REVIEW_EVENTS = ['COMMENT', 'APPROVE', 'REQUEST_CHANGES'] as const

export type GitHubPRReviewEvent = (typeof GITHUB_PR_REVIEW_EVENTS)[number]

/** GitHub rejects an empty Comment or Request changes review; only an approval may be blank. */
export function prReviewNeedsBody(event: GitHubPRReviewEvent): boolean {
  return event !== 'APPROVE'
}

/** Where the reading account stands on a PR. */
export type GitHubPRViewerReview = {
  /** GitHub refuses Approve and Request changes from the PR's own author. */
  didAuthor: boolean
  /** An approval GitHub still counts; a dismissed or replaced one is not. */
  approved?: boolean
}

export function canSubmitPRVerdict(
  event: GitHubPRReviewEvent,
  viewerReview: GitHubPRViewerReview | undefined
): boolean {
  return event === 'COMMENT' || viewerReview?.didAuthor !== true
}
