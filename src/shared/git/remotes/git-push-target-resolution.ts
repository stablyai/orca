import type { GitCommandRunner } from './git-effective-upstream'
import {
  canPushConfiguredMergeBranchTarget,
  getGitConfigValue,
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
}

export type GitPushTargetResolution =
  | ({ kind: 'target' } & ResolvedGitPushTarget)
  | { kind: 'first-publish' }
  | { kind: 'rejected'; message: string }

function formatRejectedPushTargetMessage(
  branch: string,
  remote: string,
  branchRef: string
): string {
  return `Refusing to push '${branch}' to '${remote}/${branchRef}' because the tracked branch name does not match. Push explicitly or update the branch upstream.`
}

async function canFallbackToOriginFirstPublish(
  runGit: GitCommandRunner,
  args: { branch: string; remote: string; branchRef: string; baseRef: string | null }
): Promise<boolean> {
  const { branch, remote, branchRef, baseRef } = args
  if (await isRemoteDefaultBranch(runGit, 'origin', branch)) {
    return false
  }
  const targetsRecordedBase = gitRefTargetsBranchOnRemote(baseRef, remote, branchRef)
  if (remote === 'origin') {
    if (targetsRecordedBase || (await isRemoteDefaultBranch(runGit, 'origin', branchRef))) {
      return true
    }
    return !(await remoteTrackingRefExists(runGit, 'origin', branch))
  }
  if (remote === 'upstream') {
    const tracksUpstreamBase =
      targetsRecordedBase ||
      (await isRemoteDefaultBranch(runGit, 'upstream', branchRef, { verifyRemoteHead: true }))
    if (!tracksUpstreamBase) {
      return false
    }
    return (
      (await hasConfiguredRemote(runGit, 'origin')) &&
      !(await remoteTrackingRefExists(runGit, 'origin', branch))
    )
  }
  // Never redirect non-origin/non-upstream fork remotes to origin unless an explicit base recorded on that remote is being published for the first time.
  return (
    targetsRecordedBase &&
    (await hasConfiguredRemote(runGit, 'origin')) &&
    !(await remoteTrackingRefExists(runGit, 'origin', branch))
  )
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
    if (!pushRemote || !remote || remote === '.') {
      return { kind: 'first-publish' }
    }
    if (!mergeRef) {
      return { kind: 'target', remote, refspec: 'HEAD' }
    }
    const branchRef = mergeRef.replace(/^refs\/heads\//, '')
    if (!branchRef || branchRef === mergeRef) {
      return { kind: 'first-publish' }
    }
    if (branchRef !== branch && pushRemote.branchRemote !== remote) {
      return { kind: 'target', remote, refspec: 'HEAD' }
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
      return { kind: 'target', remote, refspec: `HEAD:${branchRef}` }
    }
    if (await canFallbackToOriginFirstPublish(runGit, { branch, remote, branchRef, baseRef })) {
      return { kind: 'first-publish' }
    }
    return {
      kind: 'rejected',
      message: formatRejectedPushTargetMessage(branch, remote, branchRef)
    }
  } catch {
    return { kind: 'first-publish' }
  }
}
