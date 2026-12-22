import type { GitCommandRunner } from './git-effective-upstream'
import {
  canPushConfiguredMergeBranchTarget,
  getGitConfigValue,
  GitTrackingRefReadError,
  hasConfiguredRemote,
  isRemoteDefaultBranch,
  remoteTrackingRefExists,
  resolveConfiguredPushRemote
} from './git-configured-branch-target'
import { gitRefTargetsBranchOnRemote } from './git-remote-branch-name'
import { createGitConfigSnapshotRunner } from '../commands/git-config-snapshot-runner'
import { getGitCurrentBranchName } from '../refs/git-current-branch'

export type ResolvedGitPushTarget = {
  remote: string
  refspec: string
  preserveUpstream?: boolean
}

export type GitPushTargetResolution =
  | ({ kind: 'target' } & ResolvedGitPushTarget)
  | { kind: 'first-publish'; remote?: string; requireAbsentRemoteBranch?: string }
  | { kind: 'rejected'; message: string }

export const LOCAL_PUSH_DESTINATION_MESSAGE =
  'Push destination is configured to the local repository ("."); set branch.<name>.pushRemote to a remote to publish.'

export function formatRejectedPushTargetMessage(
  branch: string,
  remote: string,
  branchRef: string
): string {
  const reason =
    branch === branchRef
      ? 'it matches the recorded base branch'
      : 'the tracked branch name does not match'
  return `Refusing to push '${branch}' to '${remote}/${branchRef}' because ${reason}. Push explicitly or update the branch upstream.`
}

async function canFallbackToOriginFirstPublish(
  runGit: GitCommandRunner,
  args: { branch: string; remote: string; branchRef: string; baseRef: string | null }
): Promise<{ allowed: true; requireAbsentRemoteBranch?: string } | { allowed: false }> {
  const { branch, remote, branchRef, baseRef } = args
  if (await isRemoteDefaultBranch(runGit, 'origin', branch)) {
    return { allowed: false }
  }
  const targetsRecordedBase = gitRefTargetsBranchOnRemote(baseRef, remote, branchRef)
  if (remote === 'origin') {
    if (targetsRecordedBase || (await isRemoteDefaultBranch(runGit, 'origin', branchRef))) {
      return { allowed: true }
    }
  } else if (remote === 'upstream') {
    const tracksUpstreamBase =
      targetsRecordedBase ||
      (await isRemoteDefaultBranch(runGit, 'upstream', branchRef, { verifyRemoteHead: 'fetch' }))
    if (!tracksUpstreamBase || !(await hasConfiguredRemote(runGit, 'origin'))) {
      return { allowed: false }
    }
  } else if (!targetsRecordedBase || !(await hasConfiguredRemote(runGit, 'origin'))) {
    // Never redirect non-origin/non-upstream fork remotes to origin unless an explicit base recorded on that remote is being published for the first time.
    return { allowed: false }
  }
  return (await remoteTrackingRefExists(runGit, 'origin', branch))
    ? { allowed: false }
    : { allowed: true, requireAbsentRemoteBranch: branch }
}

async function resolveOriginFallbackOrReject(
  runGit: GitCommandRunner,
  args: { branch: string; remote: string; branchRef: string; baseRef: string | null }
): Promise<GitPushTargetResolution> {
  const fallback = await canFallbackToOriginFirstPublish(runGit, args)
  if (fallback.allowed) {
    return {
      kind: 'first-publish',
      remote: 'origin',
      ...(fallback.requireAbsentRemoteBranch
        ? { requireAbsentRemoteBranch: fallback.requireAbsentRemoteBranch }
        : {})
    }
  }
  return {
    kind: 'rejected',
    message: formatRejectedPushTargetMessage(args.branch, args.remote, args.branchRef)
  }
}

async function resolveHeadPushTarget(
  runGit: GitCommandRunner,
  args: { branch: string; remote: string; baseRef: string | null }
): Promise<GitPushTargetResolution> {
  if (!gitRefTargetsBranchOnRemote(args.baseRef, args.remote, args.branch)) {
    return { kind: 'target', remote: args.remote, refspec: 'HEAD' }
  }
  return resolveOriginFallbackOrReject(runGit, { ...args, branchRef: args.branch })
}

/** Resolve plain-push target, first-publish fallback, or explicit refusal.
 * Share local/SSH routing: an incorrect destination cannot be repaired by retrying. */
export async function resolveConfiguredGitPushTarget(
  execGit: GitCommandRunner
): Promise<GitPushTargetResolution> {
  const runGit = createGitConfigSnapshotRunner(execGit)
  try {
    const branch = await getGitCurrentBranchName(runGit)
    if (!branch) {
      return { kind: 'first-publish' }
    }
    const [pushRemote, mergeRef, baseRef] = await Promise.all([
      resolveConfiguredPushRemote(runGit, branch),
      getGitConfigValue(runGit, `branch.${branch}.merge`),
      getGitConfigValue(runGit, `branch.${branch}.base`)
    ])
    const remote = pushRemote?.remote
    if (!pushRemote || !remote) {
      return { kind: 'first-publish' }
    }
    if (remote === '.') {
      // Publishing to origin predates this check; never pick another remote over an explicit local destination.
      return pushRemote.isExplicitPushRemote && !(await hasConfiguredRemote(runGit, 'origin'))
        ? { kind: 'rejected', message: LOCAL_PUSH_DESTINATION_MESSAGE }
        : { kind: 'first-publish' }
    }
    if (!mergeRef) {
      return await resolveHeadPushTarget(runGit, { branch, remote, baseRef })
    }
    const branchRef = mergeRef.replace(/^refs\/heads\//, '')
    if (!branchRef || branchRef === mergeRef) {
      return pushRemote.isExplicitPushRemote
        ? await resolveHeadPushTarget(runGit, { branch, remote, baseRef })
        : { kind: 'first-publish' }
    }
    if (branchRef !== branch && pushRemote.branchRemote !== remote) {
      return await resolveHeadPushTarget(runGit, { branch, remote, baseRef })
    }
    if (
      await canPushConfiguredMergeBranchTarget(runGit, {
        branch,
        pushRemote,
        branchRef,
        baseRef,
        verifyRemoteHead: true
      })
    ) {
      // Why: A fork push should keep tracking the branch it pulls from.
      const preserveUpstream =
        branchRef === branch &&
        pushRemote.isExplicitPushRemote &&
        pushRemote.branchRemote !== null &&
        pushRemote.branchRemote !== remote
      return {
        kind: 'target',
        remote,
        refspec: `HEAD:refs/heads/${branchRef}`,
        ...(preserveUpstream ? { preserveUpstream } : {})
      }
    }
    return await resolveOriginFallbackOrReject(runGit, { branch, remote, branchRef, baseRef })
  } catch (error) {
    if (error instanceof GitTrackingRefReadError) {
      throw error
    }
    return { kind: 'first-publish' }
  }
}
