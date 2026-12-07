import type { GitCommandRunner } from './git-effective-upstream'
import {
  canPushConfiguredMergeBranchTarget,
  getGitConfigValue,
  resolveConfiguredPushRemote
} from './git-configured-branch-target'
import { createGitConfigSnapshotRunner } from '../commands/git-config-snapshot-runner'
import { getGitCurrentBranchName } from '../refs/git-current-branch'

export type ResolvedGitPushTarget = {
  remote: string
  refspec: string
}

/** Resolve plain-push remote/refspec, or null for first publish (origin HEAD).
 * Share local/SSH routing: an incorrect destination cannot be repaired by retrying. */
export async function resolveConfiguredGitPushTarget(
  execGit: GitCommandRunner
): Promise<ResolvedGitPushTarget | null> {
  const runGit = createGitConfigSnapshotRunner(execGit)
  try {
    const branch = await getGitCurrentBranchName(runGit)
    if (!branch) {
      return null
    }
    const [pushRemote, mergeRef, baseRef] = await Promise.all([
      resolveConfiguredPushRemote(runGit, branch),
      getGitConfigValue(runGit, `branch.${branch}.merge`),
      getGitConfigValue(runGit, `branch.${branch}.base`)
    ])
    const remote = pushRemote?.remote
    if (!pushRemote || !remote || remote === '.') {
      return null
    }
    if (!mergeRef) {
      return { remote, refspec: 'HEAD' }
    }
    const branchRef = mergeRef.replace(/^refs\/heads\//, '')
    if (!branchRef || branchRef === mergeRef) {
      return null
    }
    if (
      !(await canPushConfiguredMergeBranchTarget(runGit, {
        branch,
        pushRemote,
        branchRef,
        baseRef
      }))
    ) {
      return null
    }
    return { remote, refspec: `HEAD:${branchRef}` }
  } catch {
    return null
  }
}
