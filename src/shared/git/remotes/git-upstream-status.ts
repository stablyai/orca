import type { GitUpstreamStatus } from '../status/git-status-types'
import { GitConfigSnapshotKeyNotFoundError } from '../commands/git-config-snapshot-runner'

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
    ...(prev.pushesToUpstream ? { pushesToUpstream: true } : {}),
    ...(next.pullFastForwardOnly === undefined && prev.pullFastForwardOnly !== undefined
      ? { pullFastForwardOnly: prev.pullFastForwardOnly }
      : {})
  }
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

export function hasUpstreamPatchIdCollision(status: GitUpstreamStatus | undefined): boolean {
  return (
    status?.hasUpstream === true &&
    status.ahead > 0 &&
    status.behind > 0 &&
    status.hasPatchIdCollision === true &&
    status.behindCommitsArePatchEquivalent !== true
  )
}

// Create PR auto-prepare can fast-forward only behind-only branches with no local unique commits; share eligibility with intent resolution.
export function isBehindOnlyUpstream(status: GitUpstreamStatus | undefined): boolean {
  return status?.hasUpstream === true && status.ahead === 0 && status.behind > 0
}

function isMissingGitConfigKeyError(error: unknown): boolean {
  if (error instanceof GitConfigSnapshotKeyNotFoundError) {
    return true
  }
  if (!error || typeof error !== 'object') {
    return false
  }
  const candidate = error as { code?: unknown; stderr?: unknown }
  const stderr = typeof candidate.stderr === 'string' ? candidate.stderr.trim() : ''
  return candidate.code === 1 && stderr.length === 0
}

/** True when Git refuses divergent merges on pull (pull.ff=only, or merge.ff=only with pull.ff unset); undefined on unreadable config. */
export async function isPullFastForwardOnly(
  runGit: (args: string[]) => Promise<{ stdout: string }>
): Promise<boolean | undefined> {
  // Check pull.ff key presence first: even empty pull.ff="" overrides merge.ff=only.
  try {
    const { stdout } = await runGit(['config', '--get', 'pull.ff'])
    return stdout.trim() === 'only'
  } catch (error) {
    if (!isMissingGitConfigKeyError(error)) {
      return undefined
    }
  }
  try {
    const { stdout } = await runGit(['config', '--get', 'merge.ff'])
    return stdout.trim() === 'only'
  } catch (error) {
    return isMissingGitConfigKeyError(error) ? false : undefined
  }
}
