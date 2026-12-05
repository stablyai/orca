import type { GitCapabilityCache } from '../commands/git-capability-cache'
import { refreshBranchCleanupTargetRefs } from './git-branch-cleanup-fetch'
import { branchLandsInTarget, readOptionalGitStdout } from './git-branch-target-proof'

export type GitBranchCleanupExecOptions = {
  stdin?: string
  /** The command's object writes are throwaway; run it against a scratch object store. */
  discardWrittenObjects?: boolean
}

export type GitBranchCleanupExec = (
  argv: string[],
  options?: GitBranchCleanupExecOptions
) => Promise<{ stdout: string }>

/** Answers one branch/target proof, possibly from memory; `prove` must receive the runner it should use. */
export type BranchTargetProofMemo = (
  branchOid: string,
  targetOid: string,
  prove: (runGit: GitBranchCleanupExec) => Promise<boolean>
) => Promise<boolean>

function isLocalTargetRef(ref: string): boolean {
  return ref === 'HEAD' || ref.startsWith('refs/heads/') || ref.startsWith('refs/tags/')
}

function addCandidateRef(candidates: string[], ref: string | null): void {
  const trimmed = ref?.trim()
  if (!trimmed || trimmed.startsWith('-') || candidates.includes(trimmed)) {
    return
  }
  candidates.push(trimmed)
}

export async function getBranchCleanupTargetRefs(
  runGit: GitBranchCleanupExec,
  branchName: string
): Promise<string[]> {
  const candidates: string[] = []
  addCandidateRef(
    candidates,
    await readOptionalGitStdout(runGit, ['config', '--get', `branch.${branchName}.base`])
  )
  addCandidateRef(
    candidates,
    await readOptionalGitStdout(runGit, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'])
  )
  addCandidateRef(candidates, 'HEAD')
  return candidates
}

async function resolveCommitOid(runGit: GitBranchCleanupExec, ref: string): Promise<string | null> {
  return readOptionalGitStdout(runGit, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
}

export async function branchHasNoUnmergedChangesOnAnyTarget(
  runGit: GitBranchCleanupExec,
  branchName: string,
  targetRefs: string[],
  capabilities: GitCapabilityCache,
  memo?: BranchTargetProofMemo
): Promise<boolean> {
  if (targetRefs.length === 0) {
    return false
  }
  // One read keeps every target's proof about the same commit even if the branch moves meanwhile.
  const branchOid = await resolveCommitOid(runGit, `refs/heads/${branchName}`)
  if (!branchOid) {
    return false
  }
  for (const targetRef of targetRefs) {
    const targetOid = await resolveCommitOid(runGit, targetRef)
    if (!targetOid) {
      continue
    }
    const prove = (git: GitBranchCleanupExec): Promise<boolean> =>
      branchLandsInTarget(git, branchOid, targetOid, capabilities)
    if (await (memo ? memo(branchOid, targetOid, prove) : prove(runGit))) {
      return true
    }
  }
  return false
}

export async function branchHasNoUnmergedChangesWithLazyTargetRefresh(
  runGit: GitBranchCleanupExec,
  branchName: string,
  targetRefs: string[],
  capabilities: GitCapabilityCache,
  memo?: BranchTargetProofMemo
): Promise<boolean> {
  // Why: an unrefreshed remote-tracking ref may no longer represent the remote's branch contents.
  const localTargetRefs = targetRefs.filter(isLocalTargetRef)
  const refreshDependentTargetRefs = targetRefs.filter((targetRef) => !isLocalTargetRef(targetRef))
  if (
    await branchHasNoUnmergedChangesOnAnyTarget(
      runGit,
      branchName,
      localTargetRefs,
      capabilities,
      memo
    )
  ) {
    return true
  }
  const refreshed = await refreshBranchCleanupTargetRefs(runGit, refreshDependentTargetRefs)
  return branchHasNoUnmergedChangesOnAnyTarget(runGit, branchName, refreshed, capabilities, memo)
}
