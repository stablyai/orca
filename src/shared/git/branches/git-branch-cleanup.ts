import type { GitCapabilityCache } from '../commands/git-capability-cache'
import { refreshBranchCleanupTargetRefs } from './git-branch-cleanup-fetch'
import { branchLandsInTarget, readOptionalGitStdout } from './git-branch-target-proof'
import { isProofAnswerExit } from './git-branch-unlanded-memo'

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
  const [branchBase, originHead] = await Promise.all([
    readOptionalGitStdout(runGit, ['config', '--get', `branch.${branchName}.base`]),
    readOptionalGitStdout(runGit, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'])
  ])
  const candidates: string[] = []
  addCandidateRef(candidates, branchBase)
  addCandidateRef(candidates, originHead)
  addCandidateRef(candidates, 'HEAD')
  return candidates
}

async function resolveCommitOid(runGit: GitBranchCleanupExec, ref: string): Promise<string | null> {
  return readOptionalGitStdout(runGit, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
}

async function branchHasNoUnmergedChangesWithSeenTargets(
  runGit: GitBranchCleanupExec,
  branchName: string,
  targetRefs: string[],
  capabilities: GitCapabilityCache,
  memo: BranchTargetProofMemo | undefined,
  seenTargetsByBranch: Map<string, Set<string>>
): Promise<boolean> {
  if (targetRefs.length === 0) {
    return false
  }
  // One read keeps every target's proof about the same commit even if the branch moves meanwhile.
  const [branchOid, firstTargetOid] = await Promise.all([
    resolveCommitOid(runGit, `refs/heads/${branchName}`),
    resolveCommitOid(runGit, targetRefs[0])
  ])
  if (!branchOid) {
    return false
  }
  let seenTargetOids = seenTargetsByBranch.get(branchOid)
  if (!seenTargetOids) {
    seenTargetOids = new Set<string>()
    seenTargetsByBranch.set(branchOid, seenTargetOids)
  }
  for (let index = 0; index < targetRefs.length; index += 1) {
    const targetOid =
      index === 0 ? firstTargetOid : await resolveCommitOid(runGit, targetRefs[index])
    if (!targetOid || seenTargetOids.has(targetOid)) {
      continue
    }
    let conclusive = true
    const prove = (git: GitBranchCleanupExec): Promise<boolean> =>
      branchLandsInTarget(
        async (argv, options) => {
          try {
            return await git(argv, options)
          } catch (error) {
            conclusive &&= isProofAnswerExit(argv, error)
            throw error
          }
        },
        branchOid,
        targetOid,
        capabilities
      )
    if (await (memo ? memo(branchOid, targetOid, prove) : prove(runGit))) {
      return true
    }
    // Only deduplicate conclusive negative proofs so transient failures can succeed after refresh.
    if (conclusive) {
      seenTargetOids.add(targetOid)
    }
  }
  return false
}

export async function branchHasNoUnmergedChangesOnAnyTarget(
  runGit: GitBranchCleanupExec,
  branchName: string,
  targetRefs: string[],
  capabilities: GitCapabilityCache,
  memo?: BranchTargetProofMemo
): Promise<boolean> {
  return branchHasNoUnmergedChangesWithSeenTargets(
    runGit,
    branchName,
    targetRefs,
    capabilities,
    memo,
    new Map()
  )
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
  const seenTargetsByBranch = new Map<string, Set<string>>()
  if (
    await branchHasNoUnmergedChangesWithSeenTargets(
      runGit,
      branchName,
      localTargetRefs,
      capabilities,
      memo,
      seenTargetsByBranch
    )
  ) {
    return true
  }
  const refreshed = await refreshBranchCleanupTargetRefs(runGit, refreshDependentTargetRefs)
  return branchHasNoUnmergedChangesWithSeenTargets(
    runGit,
    branchName,
    refreshed,
    capabilities,
    memo,
    seenTargetsByBranch
  )
}
