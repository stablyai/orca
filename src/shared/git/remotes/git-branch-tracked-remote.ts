import { getGitConfigValue, resolveConfiguredPushRemote } from './git-configured-branch-target'
import type { GitCommandRunner } from './git-effective-upstream'
import { gitRefTargetsBranchOnRemote } from './git-remote-branch-name'

/** Whether the branch tracks its same-named branch on another remote, even once that ref is gone:
 *  then origin/<branch> is someone else's, unless pushes go to origin. */
export async function tracksOwnBranchOutsideOrigin(
  runGit: GitCommandRunner,
  currentBranchName: string
): Promise<boolean> {
  const [push, mergeRef, baseRef] = await Promise.all([
    resolveConfiguredPushRemote(runGit, currentBranchName),
    getGitConfigValue(runGit, `branch.${currentBranchName}.merge`),
    getGitConfigValue(runGit, `branch.${currentBranchName}.base`)
  ])
  const remote = push?.branchRemote
  return (
    !!remote &&
    remote !== '.' &&
    remote !== 'origin' &&
    push.remote !== 'origin' &&
    mergeRef === `refs/heads/${currentBranchName}` &&
    !gitRefTargetsBranchOnRemote(baseRef, remote, currentBranchName)
  )
}
