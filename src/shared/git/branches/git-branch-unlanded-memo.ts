import type { GitCapabilityCache } from '../commands/git-capability-cache'
import { findGitSubcommandIndex } from '../commands/git-command-classification'
import type { BranchTargetProofMemo, GitBranchCleanupExec } from './git-branch-cleanup'
import { printedMergedTreeId } from './git-branch-tree-proof'

// About 3,000 worktrees times a few distinct target commits each.
const MAX_ENTRIES = 8192
// Bounds how long config, attribute or Git-version drift can keep a stale "not landed".
const MAX_AGE_MS = 24 * 60 * 60_000

/** "Not landed" proofs by object-store scope and commit pair; a landed answer is never stored, so a hit cannot make work deletable. */
export class UnlandedBranchProofs {
  private readonly provenAtMs = new Map<string, number>()

  has(key: string): boolean {
    const provenAtMs = this.provenAtMs.get(key)
    if (provenAtMs === undefined) {
      return false
    }
    this.provenAtMs.delete(key)
    const ageMs = Date.now() - provenAtMs
    if (ageMs < 0 || ageMs >= MAX_AGE_MS) {
      return false
    }
    this.provenAtMs.set(key, provenAtMs)
    return true
  }

  remember(key: string): void {
    this.provenAtMs.delete(key)
    this.provenAtMs.set(key, Date.now())
    while (this.provenAtMs.size > MAX_ENTRIES) {
      const oldest = this.provenAtMs.keys().next()
      if (oldest.done) {
        break
      }
      this.provenAtMs.delete(oldest.value)
    }
  }
}

function exitedWithCode1(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 1
}

/** Exit 1 is the answer for these two; every other failure, timeout or abort leaves the proof inconclusive. */
export function isProofAnswerExit(argv: string[], error: unknown): boolean {
  if (!exitedWithCode1(error)) {
    return false
  }
  if (argv[0] === 'merge-base' && argv[1] === '--is-ancestor') {
    return true
  }
  return argv[findGitSubcommandIndex(argv)] === 'merge-tree' && printedMergedTreeId(error)
}

/** Serves and stores conclusive "not landed" answers; `scope` must name the object store and everything else the proof reads. */
export function createUnlandedProofMemo(args: {
  proofs: UnlandedBranchProofs
  scope: string
  rereadScope: () => Promise<string | null>
  runGit: GitBranchCleanupExec
  capabilities: GitCapabilityCache
}): BranchTargetProofMemo {
  const { proofs, scope, rereadScope, runGit, capabilities } = args
  return async (branchOid, targetOid, prove) => {
    const key = JSON.stringify([scope, branchOid, targetOid])
    // Revalidate scope before serving a cached negative proof so a mid-run history rewrite (e.g. refs/replace) cannot mask a landed branch.
    if (proofs.has(key) && (await rereadScope()) === scope) {
      return false
    }
    let conclusive = true
    const landed = await prove(async (argv, options) => {
      try {
        return await runGit(argv, options)
      } catch (error) {
        conclusive &&= isProofAnswerExit(argv, error)
        throw error
      }
    })
    if (
      !landed &&
      conclusive &&
      // Without merge-tree --write-tree the answer reflects this Git's fallback, not the commits.
      capabilities.isKnownSupported('merge-tree-write-tree') &&
      // A history rewrite during the proof would file its answer under the old scope.
      (await rereadScope()) === scope
    ) {
      proofs.remember(key)
    }
    return landed
  }
}
