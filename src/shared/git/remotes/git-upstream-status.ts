import type { GitUpstreamStatus } from '../status/git-status-types'

export type DivergedUpstreamProbe = {
  behindCommitsArePatchEquivalent: boolean
  hasPatchIdCollision?: boolean
  // The upstream tip, so a marker set at rebase time notices any later fetch that moves it.
  upstreamOid?: string
}

export function shouldForcePushWithLeaseForUpstream(
  status: GitUpstreamStatus | undefined
): boolean {
  return (
    status?.hasUpstream === true &&
    status.ahead > 0 &&
    status.behind > 0 &&
    status.behindCommitsArePatchEquivalent === true
  )
}

// Create PR auto-prepare can fast-forward only behind-only branches with no local unique commits; share eligibility with intent resolution.
export function isBehindOnlyUpstream(status: GitUpstreamStatus | undefined): boolean {
  return status?.hasUpstream === true && status.ahead === 0 && status.behind > 0
}
