import type { GitCapabilityCache } from '../commands/git-capability-cache'
import { iterateProcessOutputLines } from '../../process-observation/process-output-field-scanner'
import { worktreeBaseRefFamily } from '../../worktree/base-refs/base-ref'
import { refreshBranchCleanupTargetRefs } from './git-branch-cleanup-fetch'
import { branchLandsInTarget } from './git-branch-target-proof'
import { readOptionalGitStdout } from './git-optional-stdout'
import { isProofAnswerExit } from './git-branch-unlanded-memo'

export type GitBranchCleanupExecOptions = {
  stdin?: string
  /** The command's object writes are throwaway; run it against a scratch object store. */
  discardWrittenObjects?: boolean
  /** Decode stdout one char per byte instead of as UTF-8. */
  encoding?: 'latin1'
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

async function qualifyCleanupTargetRef(
  runGit: GitBranchCleanupExec,
  ref: string | null
): Promise<string | null> {
  const trimmed = ref?.trim()
  if (!trimmed || trimmed.startsWith('-')) {
    return null
  }
  if (trimmed === 'HEAD' || trimmed.startsWith('refs/')) {
    return trimmed
  }
  return (
    (await readOptionalGitStdout(runGit, [
      'rev-parse',
      '--symbolic-full-name',
      '--verify',
      '--quiet',
      trimmed
    ])) ?? trimmed
  )
}

export async function getBranchCleanupTargetRefs(
  runGit: GitBranchCleanupExec,
  branchName: string
): Promise<string[]> {
  const [rawBranchBase, originHead, headSymbolicRef] = await Promise.all([
    readOptionalGitStdout(runGit, ['config', '--get', `branch.${branchName}.base`]),
    readOptionalGitStdout(runGit, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']),
    readOptionalGitStdout(runGit, ['symbolic-ref', '--quiet', 'HEAD'])
  ])
  const selfRef = `refs/heads/${branchName}`
  const candidates: string[] = []
  if (rawBranchBase) {
    // Git rejects `refs/heads/<name>@{upstream}`; pass the short branch name after `--end-of-options`.
    const safeBranchName = branchName && !branchName.startsWith('-') ? branchName : null
    const [branchBase, upstreamRef, pushRef] = await Promise.all([
      qualifyCleanupTargetRef(runGit, rawBranchBase),
      safeBranchName
        ? readOptionalGitStdout(runGit, [
            'rev-parse',
            '--symbolic-full-name',
            '--verify',
            '--quiet',
            '--end-of-options',
            `${safeBranchName}@{upstream}`
          ])
        : Promise.resolve(null),
      safeBranchName
        ? readOptionalGitStdout(runGit, [
            'rev-parse',
            '--symbolic-full-name',
            '--verify',
            '--quiet',
            '--end-of-options',
            `${safeBranchName}@{push}`
          ])
        : Promise.resolve(null)
    ])
    // A reused or renamed branch can record itself (or its own upstream/push ref) as base; never treat it as its own merge target.
    const isSelfTarget =
      !branchBase ||
      branchBase === selfRef ||
      (branchBase === 'HEAD' && headSymbolicRef === selfRef) ||
      worktreeBaseRefFamily(branchBase) === branchName ||
      branchBase === upstreamRef ||
      branchBase === pushRef
    if (!isSelfTarget) {
      addCandidateRef(candidates, branchBase)
    }
  }
  if (originHead) {
    addCandidateRef(candidates, originHead)
  } else {
    // Enumerate `refs/remotes/` rather than `refs/remotes/*/HEAD` so slash-containing remote names (e.g. `team/mirror`) match.
    const remoteHeadsOutput = await readOptionalGitStdout(runGit, [
      'for-each-ref',
      '--format=%(refname)%00%(symref)',
      'refs/remotes/'
    ])
    if (remoteHeadsOutput) {
      for (const line of iterateProcessOutputLines(remoteHeadsOutput)) {
        const separator = line.indexOf('\0')
        if (separator === -1) {
          continue
        }
        const ref = line.slice(0, separator)
        if (!ref.endsWith('/HEAD')) {
          continue
        }
        const target = line.slice(separator + 1).trim()
        const remotePrefix = ref.slice(0, -'HEAD'.length)
        const isSelfRemoteTarget = target.startsWith(remotePrefix)
          ? target.slice(remotePrefix.length) === branchName
          : worktreeBaseRefFamily(target) === branchName
        if (target.startsWith('refs/remotes/') && target !== selfRef && !isSelfRemoteTarget) {
          addCandidateRef(candidates, target)
        }
      }
    }
  }
  if (headSymbolicRef !== selfRef) {
    addCandidateRef(candidates, 'HEAD')
  }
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
  memo?: BranchTargetProofMemo,
  knownBranchOid?: string
): Promise<boolean> {
  if (targetRefs.length === 0) {
    return false
  }
  // One read keeps every target's proof about the same commit even if the branch moves meanwhile.
  const [branchOid, firstTargetOid] = await Promise.all([
    knownBranchOid
      ? Promise.resolve(knownBranchOid)
      : resolveCommitOid(runGit, `refs/heads/${branchName}`),
    resolveCommitOid(runGit, targetRefs[0])
  ])
  if (!branchOid) {
    return false
  }
  const seenTargetOids = new Set<string>()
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
    // Only deduplicate conclusive negative proofs within this pass; cross-pass reuse is owned by `memo` under scope validation.
    if (conclusive) {
      seenTargetOids.add(targetOid)
    }
  }
  return false
}

export async function branchHasNoUnmergedChangesWithLazyTargetRefresh(
  runGit: GitBranchCleanupExec,
  branchName: string,
  targetRefs: string[],
  capabilities: GitCapabilityCache,
  memo?: BranchTargetProofMemo,
  knownBranchOid?: string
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
      memo,
      knownBranchOid
    )
  ) {
    return true
  }
  const refreshed = await refreshBranchCleanupTargetRefs(runGit, refreshDependentTargetRefs)
  return branchHasNoUnmergedChangesOnAnyTarget(
    runGit,
    branchName,
    refreshed,
    capabilities,
    memo,
    knownBranchOid
  )
}
