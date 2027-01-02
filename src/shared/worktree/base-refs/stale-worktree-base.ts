/** Why a new workspace started from an older copy of its base. */
export type StaleWorktreeBase = {
  /** `origin/main` */
  base: string
  remote: string
  cause: 'auth' | 'network' | 'timeout' | 'missing_branch' | 'other'
  /** The one Git output line that says why, credentials removed. */
  reason?: string
  /** The same facts as one English sentence, which the create's `warning` also carries for older clients. */
  message: string
}

export type StaleWorktreeBaseRetryResult =
  | { status: 'updated' }
  /** The fetch worked, but the checkout could not be fast-forwarded to it. */
  | { status: 'not_moved' }
  | { status: 'fetch_failed'; staleBase: StaleWorktreeBase }
