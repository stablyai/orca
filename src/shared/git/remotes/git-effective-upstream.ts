import { getPublishTargetRemoteRef } from './git-publish-target-status'
import { readPullFastForwardOnly, type DivergedUpstreamProbe } from './git-upstream-status'
import { isNoUpstreamError, isUnmappedUpstreamError } from './git-remote-error'
import type { GitUpstreamStatus } from '../status/git-status-types'
import {
  getConfiguredBranchRemoteUpstream,
  getGitConfigValue,
  hasConfiguredRemote,
  resolveConfiguredBranchPushTarget
} from './git-configured-branch-target'
import { tracksOwnBranchOutsideOrigin } from './git-branch-tracked-remote'
import {
  extractDestinationBranch,
  resolveConfiguredGitPushTarget
} from './git-push-target-resolution'
import { splitRemoteBranchName } from './git-remote-branch-name'
import { parseGitRevListAheadBehindCounts } from '../refs/git-rev-list-output'
import { iterateProcessOutputLines } from '../../process-observation/process-output-field-scanner'
import { createGitConfigSnapshotRunner } from '../commands/git-config-snapshot-runner'
import { getGitCurrentBranchName } from '../refs/git-current-branch'

export type GitCommandRunner = (args: string[]) => Promise<{ stdout: string }>

export type EffectiveGitUpstream =
  | {
      upstreamName: string
      upstreamRef: string
      remoteName: string | null
      branchName: string
      isConfiguredUpstream: true
    }
  | {
      upstreamName: string
      remoteName: string
      branchName: string
      isConfiguredUpstream: false
    }

export async function splitRemoteBranchNameByKnownRemote(
  runGit: GitCommandRunner,
  refName: string
): Promise<{ remoteName: string; branchName: string } | null> {
  try {
    const { stdout } = await runGit(['remote'])
    let bestRemoteName: string | null = null
    for (const rawLine of iterateProcessOutputLines(stdout)) {
      const remoteName = rawLine.trim()
      // Why: preserve longest-remote matching for remote names that contain slashes.
      if (
        !remoteName ||
        refName === remoteName ||
        !refName.startsWith(`${remoteName}/`) ||
        (bestRemoteName && bestRemoteName.length >= remoteName.length)
      ) {
        continue
      }
      bestRemoteName = remoteName
    }
    if (!bestRemoteName) {
      return null
    }
    const branchName = refName.slice(bestRemoteName.length + 1)
    return branchName ? { remoteName: bestRemoteName, branchName } : null
  } catch {
    return null
  }
}

async function getConfiguredUpstream(
  runGit: GitCommandRunner
): Promise<EffectiveGitUpstream | null> {
  try {
    // Why: --abbrev-ref prints remotes/origin/main when a local branch or tag is named origin/main,
    // so split the full ref and keep the abbreviated name for display.
    const { stdout } = await runGit([
      'rev-parse',
      '--symbolic-full-name',
      'HEAD@{u}',
      '--abbrev-ref',
      'HEAD@{u}'
    ])
    const [fullName = '', upstreamName = ''] = stdout.split(/\r?\n/).map((line) => line.trim())
    if (!upstreamName) {
      return null
    }
    const localBranchName = stripRefPrefix(fullName, 'refs/heads/')
    const parsed =
      localBranchName === null
        ? splitRemoteBranchName(stripRefPrefix(fullName, 'refs/remotes/') ?? upstreamName)
        : null
    return {
      upstreamName,
      upstreamRef: fullName || upstreamName,
      remoteName: parsed?.remoteName ?? null,
      branchName: parsed?.branchName ?? localBranchName ?? upstreamName,
      isConfiguredUpstream: true
    }
  } catch (error) {
    if (isNoUpstreamError(error)) {
      return null
    }
    // Push records the branch even in a clone that never fetches it.
    const branch = isUnmappedUpstreamError(error) ? await getGitCurrentBranchName(runGit) : null
    if (!branch) {
      throw error
    }
    const pushed = await getConfiguredBranchRemoteUpstream(
      runGit,
      branch,
      (remoteName, branchName) => remoteTrackingRefExists(runGit, remoteName, branchName)
    )
    if (pushed || !(await tracksConfiguredRemote(runGit, branch))) {
      return pushed
    }
    throw error
  }
}

/** False for a URL or a name without a remote, such as a fork whose remote isn't set up yet. */
async function tracksConfiguredRemote(runGit: GitCommandRunner, branch: string): Promise<boolean> {
  const remote = await getGitConfigValue(runGit, `branch.${branch}.remote`)
  return remote === null || hasConfiguredRemote(runGit, remote)
}

function stripRefPrefix(refName: string, prefix: string): string | null {
  return refName.startsWith(prefix) ? refName.slice(prefix.length) : null
}

async function remoteTrackingRefExists(
  runGit: GitCommandRunner,
  remoteName: string,
  branchName: string
): Promise<boolean> {
  try {
    await runGit(['rev-parse', '--verify', '--quiet', `refs/remotes/${remoteName}/${branchName}`])
    return true
  } catch {
    return false
  }
}

async function resolveEffectiveGitUpstreamForBranch(
  runGit: GitCommandRunner,
  currentBranchName: string | null,
  preloadedConfigured: EffectiveGitUpstream | null
): Promise<EffectiveGitUpstream | null> {
  let configured = preloadedConfigured

  if (configured) {
    if (
      currentBranchName &&
      configured.remoteName === 'origin' &&
      configured.branchName !== currentBranchName &&
      configured.branchName.includes('/')
    ) {
      const parsed = await splitRemoteBranchNameByKnownRemote(
        runGit,
        `${configured.remoteName}/${configured.branchName}`
      )
      if (parsed) {
        configured = { ...configured, ...parsed }
      }
    }

    if (!currentBranchName || configured.branchName === currentBranchName) {
      return configured
    }

    // Legacy worktrees tracked origin/main while publishing same-name branches; pull/sync must follow the existing publish branch.
    if (
      configured.remoteName === 'origin' &&
      (await remoteTrackingRefExists(runGit, configured.remoteName, currentBranchName))
    ) {
      return {
        upstreamName: `${configured.remoteName}/${currentBranchName}`,
        remoteName: configured.remoteName,
        branchName: currentBranchName,
        isConfiguredUpstream: false
      }
    }

    return configured
  }

  if (currentBranchName) {
    const branchRemoteUpstream = await getConfiguredBranchRemoteUpstream(
      runGit,
      currentBranchName,
      (remoteName, branchName) => remoteTrackingRefExists(runGit, remoteName, branchName)
    )
    if (branchRemoteUpstream) {
      // URL-valued branch.remote breaks HEAD@{u}; legacy fork-review worktrees can still supply a usable merge target.
      return branchRemoteUpstream
    }
  }

  if (
    currentBranchName &&
    (await remoteTrackingRefExists(runGit, 'origin', currentBranchName)) &&
    !(await tracksOwnBranchOutsideOrigin(runGit, currentBranchName))
  ) {
    return {
      upstreamName: `origin/${currentBranchName}`,
      remoteName: 'origin',
      branchName: currentBranchName,
      isConfiguredUpstream: false
    }
  }

  return null
}

export async function resolveEffectiveGitUpstream(
  execGit: GitCommandRunner
): Promise<EffectiveGitUpstream | null> {
  const runGit = createGitConfigSnapshotRunner(execGit)
  const [currentBranchName, configured] = await Promise.all([
    getGitCurrentBranchName(runGit),
    getConfiguredUpstream(runGit)
  ])
  return resolveEffectiveGitUpstreamForBranch(runGit, currentBranchName, configured)
}

type FormerBranchTipReader = (
  runGit: GitCommandRunner,
  branchName: string,
  upstream: EffectiveGitUpstream
) => Promise<string | null>

export async function getEffectiveGitUpstreamStatus(
  execGit: GitCommandRunner,
  probeDivergedUpstream?: (upstreamName: string) => Promise<DivergedUpstreamProbe>,
  readFormerBranchTip?: FormerBranchTipReader
): Promise<GitUpstreamStatus> {
  return (await resolveGitUpstreamStatus(execGit, probeDivergedUpstream, readFormerBranchTip))
    .status
}

export async function resolveGitUpstreamStatus(
  execGit: GitCommandRunner,
  probeDivergedUpstream?: (upstreamName: string) => Promise<DivergedUpstreamProbe>,
  readFormerBranchTip?: FormerBranchTipReader
): Promise<{ upstream: EffectiveGitUpstream | null; status: GitUpstreamStatus }> {
  const runGit = createGitConfigSnapshotRunner(execGit)
  const [currentBranchName, configured] = await Promise.all([
    getGitCurrentBranchName(runGit),
    getConfiguredUpstream(runGit)
  ])
  const upstream = await resolveEffectiveGitUpstreamForBranch(runGit, currentBranchName, configured)
  if (!upstream) {
    return { upstream, status: await getNoGitUpstreamStatus(runGit, currentBranchName) }
  }

  const status = await getGitUpstreamStatusForUpstreamName(
    runGit,
    upstream,
    probeDivergedUpstream,
    currentBranchName ?? undefined,
    currentBranchName && (await readFormerBranchTip?.(runGit, currentBranchName, upstream))
  )
  return { upstream, status }
}

/** Uses the resolver plain Push uses; first-publish, refusals and read errors count as elsewhere. */
async function pushDestinationIsUpstream(
  runGit: GitCommandRunner,
  branch: string,
  upstreamName: string
): Promise<boolean> {
  // A status read never goes to the network; an answer that needs ls-remote counts as unknown.
  let neededNetwork = false
  const localOnly: GitCommandRunner = (args) => {
    if (args[0] === 'ls-remote') {
      neededNetwork = true
      return Promise.reject(new Error('ls-remote skipped during status read'))
    }
    return runGit(args)
  }
  const target = await resolveConfiguredGitPushTarget(localOnly).catch(() => null)
  if (neededNetwork || target?.kind !== 'target') {
    return false
  }
  return upstreamNamesBranch(
    upstreamName,
    target.remote,
    extractDestinationBranch(target.refspec, branch)
  )
}

export function upstreamNamesBranch(upstreamName: string, remote: string, branch: string): boolean {
  const destination = `${remote}/${branch}`
  // Git abbreviates as remotes/<remote>/<branch> when a local branch shares that name.
  return upstreamName === destination || upstreamName === `remotes/${destination}`
}

/** Status of a branch with no readable upstream ref; branch push config alone decides the push target. */
export async function getNoGitUpstreamStatus(
  runGit: GitCommandRunner,
  currentBranchName: string | null
): Promise<GitUpstreamStatus> {
  const pushTarget = currentBranchName
    ? await resolveConfiguredBranchPushTarget(runGit, currentBranchName)
    : null
  // Like getPublishTargetStatus, a missing target ref keeps its name so a linked review can match it.
  return {
    hasUpstream: false,
    ...(pushTarget?.upstreamName ? { upstreamName: pushTarget.upstreamName } : {}),
    ahead: 0,
    behind: 0,
    ...(pushTarget ? { hasConfiguredPushTarget: true } : {})
  }
}

export function effectiveGitUpstreamRef(upstream: EffectiveGitUpstream): string {
  // A local branch or tag can shadow even a formerly unambiguous display name between polls.
  return upstream.isConfiguredUpstream ? upstream.upstreamRef : getPublishTargetRemoteRef(upstream)
}

/** Refresh ahead/behind with one rev-list when branch/config-derived upstream resolution is already cached. */
export async function getGitUpstreamStatusForUpstreamName(
  runGit: GitCommandRunner,
  upstream: EffectiveGitUpstream,
  probeDivergedUpstream?: (upstreamName: string) => Promise<DivergedUpstreamProbe>,
  currentBranchName?: string,
  formerBranchTip?: string | null
): Promise<GitUpstreamStatus> {
  const { upstreamName } = upstream
  // Force Push leases on this commit, so compare with it and not with a ref that a fetch can move.
  const ref = formerBranchTip || effectiveGitUpstreamRef(upstream)
  const { stdout } = await runGit(['rev-list', '--left-right', '--count', `HEAD...${ref}`])
  const counts = parseGitRevListAheadBehindCounts(stdout)
  if (counts.status === 'unexpected-field-count') {
    throw new Error(`Unexpected git rev-list output: ${JSON.stringify(stdout)}`)
  }
  if (counts.status === 'unparseable-counts') {
    throw new Error(`Unparseable git rev-list counts: ${JSON.stringify(stdout)}`)
  }

  const diverged =
    counts.ahead > 0 && counts.behind > 0 && probeDivergedUpstream
      ? await probeDivergedUpstream(ref)
      : undefined
  // Config reads come from the caller's config snapshot, and only twins need to know where Force Push lands.
  const [pushesToUpstream, pullFastForwardOnly] = diverged?.hasPatchIdCollision
    ? await Promise.all([
        currentBranchName
          ? pushDestinationIsUpstream(runGit, currentBranchName, upstreamName)
          : false,
        readPullFastForwardOnly(runGit)
      ])
    : [false, false]

  return {
    hasUpstream: true,
    upstreamName,
    ahead: counts.ahead,
    behind: counts.behind,
    ...(formerBranchTip ? { formerBranchTip } : {}),
    ...(diverged
      ? {
          ...(diverged.behindCommitsArePatchEquivalent !== undefined
            ? { behindCommitsArePatchEquivalent: diverged.behindCommitsArePatchEquivalent }
            : {}),
          ...(diverged.hasPatchIdCollision ? { hasPatchIdCollision: true } : {}),
          ...(pushesToUpstream ? { pushesToUpstream: true } : {}),
          ...(pullFastForwardOnly ? { pullFastForwardOnly: true } : {}),
          ...(diverged.headOid ? { headOid: diverged.headOid } : {}),
          ...(diverged.upstreamOid ? { upstreamOid: diverged.upstreamOid } : {})
        }
      : {})
  }
}
