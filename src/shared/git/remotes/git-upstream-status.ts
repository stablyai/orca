import type { GitUpstreamStatus } from '../status/git-status-types'
import type { GitPushLease } from '../../worktree/types'

export type GitUpstreamDivergedProbeMode = 'exact' | 'fast'

export type DivergedUpstreamProbe = {
  behindCommitsArePatchEquivalent?: boolean
  hasPatchIdCollision?: boolean
  // Tip OIDs so rebase markers and fast polls notice any ref movement on either side.
  headOid?: string
  upstreamOid?: string
}

/** Keep an earlier exact-diff verdict across fast polls while both tips and counts still match. */
export function preserveVerifiedDivergenceFields(
  prev: GitUpstreamStatus | undefined,
  next: GitUpstreamStatus
): GitUpstreamStatus {
  if (
    next.behindCommitsArePatchEquivalent !== undefined ||
    !prev ||
    prev.behindCommitsArePatchEquivalent === undefined ||
    !next.hasUpstream ||
    !prev.hasUpstream ||
    next.ahead <= 0 ||
    next.behind <= 0 ||
    prev.upstreamName !== next.upstreamName ||
    prev.ahead !== next.ahead ||
    prev.behind !== next.behind ||
    !next.headOid ||
    !next.upstreamOid ||
    prev.headOid !== next.headOid ||
    prev.upstreamOid !== next.upstreamOid
  ) {
    return next
  }
  return {
    ...next,
    behindCommitsArePatchEquivalent: prev.behindCommitsArePatchEquivalent,
    ...(prev.hasPatchIdCollision ? { hasPatchIdCollision: true } : {}),
    ...(prev.pullFastForwardOnly ? { pullFastForwardOnly: true } : {}),
    ...(prev.pushesToUpstream ? { pushesToUpstream: true } : {}),
    // A fast poll sets it before the text is compared; the earlier comparison knows better.
    orcaRebasedUpstream: prev.orcaRebasedUpstream
  }
}

export function shouldForcePushWithLeaseForUpstream(
  status: GitUpstreamStatus | undefined
): boolean {
  return (
    status?.hasUpstream === true &&
    status.ahead > 0 &&
    status.behind > 0 &&
    (status.behindCommitsArePatchEquivalent === true || status.orcaRebasedUpstream === true)
  )
}

/** The remote commit on screen. A status without one leaves Force Push on Git's own, weaker lease. */
export function displayedPushLease(
  status: Pick<GitUpstreamStatus, 'hasUpstream' | 'upstreamName' | 'upstreamOid'> | undefined
): GitPushLease | undefined {
  return status?.hasUpstream && status.upstreamName && status.upstreamOid
    ? { upstreamName: status.upstreamName, upstreamOid: status.upstreamOid }
    : undefined
}

export function hasUpstreamPatchIdCollision(status: GitUpstreamStatus | undefined): boolean {
  return (
    status?.hasUpstream === true &&
    status.ahead > 0 &&
    status.behind > 0 &&
    status.hasPatchIdCollision === true &&
    status.behindCommitsArePatchEquivalent !== true
  )
}

/** Read live, and only once twins are found, so polls of other branches spawn nothing extra. */
export async function readPullFastForwardOnly(
  runGit: (args: string[]) => Promise<{ stdout: string }>
): Promise<boolean> {
  const pullFf = await runGit(['config', '--get', 'pull.ff']).catch(() => null)
  return pullFf?.stdout.trim() === 'only'
}

// Create PR auto-prepare can fast-forward only behind-only branches with no local unique commits; share eligibility with intent resolution.
export function isBehindOnlyUpstream(status: GitUpstreamStatus | undefined): boolean {
  return status?.hasUpstream === true && status.ahead === 0 && status.behind > 0
}
