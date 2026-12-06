export const GITHUB_PR_REVIEW_EVENTS = ['COMMENT', 'APPROVE', 'REQUEST_CHANGES'] as const

export type GitHubPRReviewEvent = (typeof GITHUB_PR_REVIEW_EVENTS)[number]

/** GitHub rejects an empty Comment or Request changes review; only an approval may be blank. */
export function prReviewNeedsBody(event: GitHubPRReviewEvent): boolean {
  return event !== 'APPROVE'
}
