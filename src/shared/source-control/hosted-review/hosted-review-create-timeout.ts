// A slow Gitea server can hold the host for 2 min of duplicate checks, a 1 min POST and a re-read of
// an unconfirmed result. Giving up sooner reports a failure for a pull request the host still opens.
const GITEA_CREATE_RESPONSE_TIMEOUT_MS = 5 * 60_000

/** Reply budget for hostedReview.create once the host is connected; empty keeps the caller's own. */
export function hostedReviewCreateReplyBudget(provider: string): { responseTimeoutMs?: number } {
  return provider === 'gitea' ? { responseTimeoutMs: GITEA_CREATE_RESPONSE_TIMEOUT_MS } : {}
}
