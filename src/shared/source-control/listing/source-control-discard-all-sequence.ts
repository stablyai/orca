import type { GitStatusEntry } from '../../git/status/git-status-types'

export type DiscardAllArea = 'staged' | 'unstaged' | 'untracked'

/** Exclude unresolved/local resolutions from bulk discard to avoid recreating conflicts or losing resolved work. */
export function getDiscardAllPaths(
  entries: readonly GitStatusEntry[],
  area: DiscardAllArea
): string[] {
  return entries
    .filter(
      (entry) =>
        (entry.area === area || (area === 'unstaged' && entry.area === 'untracked')) &&
        entry.conflictStatus !== 'unresolved' &&
        entry.conflictStatus !== 'resolved_locally' &&
        !entry.submoduleRoot &&
        (area === 'staged' || !isWorktreeUndiscardableGitlink(entry))
    )
    .flatMap((entry) =>
      area === 'staged' && entry.status === 'renamed' && entry.oldPath
        ? [entry.path, entry.oldPath]
        : [entry.path]
    )
}

export type StageAllArea = 'unstaged' | 'untracked'

/** Exclude unresolved conflicts before git add clears u records; include local resolutions so staging can finish them. */
export function getStageAllPaths(entries: readonly GitStatusEntry[], area: StageAllArea): string[] {
  return entries
    .filter((entry) => entry.area === area && isStageableStatusEntry(entry))
    .map((entry) => entry.path)
}

/** Old paths of the unstaged renames among `paths`. One outside the workspace is not ours to stage. */
export function getRenameSources(
  entries: readonly GitStatusEntry[],
  paths: readonly string[]
): string[] {
  const requested = new Set(paths)
  return entries.flatMap((entry) =>
    // A modified row of a staged rename also carries oldPath; only a rename row owns it.
    entry.area === 'unstaged' &&
    entry.status === 'renamed' &&
    entry.oldPath &&
    !entry.oldPath.startsWith('../') &&
    requested.has(entry.path)
      ? [entry.oldPath]
      : []
  )
}

export function isStageableStatusEntry(entry: GitStatusEntry): boolean {
  return (
    (entry.area === 'unstaged' || entry.area === 'untracked') &&
    entry.conflictStatus !== 'unresolved' &&
    // Parent git add cannot stage inner submodule worktree files.
    !entry.submoduleRoot &&
    !isSubmoduleWorktreeOnlyChange(entry)
  )
}

/** Non-recursive restore leaves a present submodule's checkout untouched, so only a deleted one can be restored. */
export function isWorktreeUndiscardableGitlink(entry: GitStatusEntry): boolean {
  return !!entry.submodule && entry.status !== 'deleted' && entry.submodule.restoreRecurses !== true
}

export function isSubmoduleWorktreeOnlyChange(entry: GitStatusEntry): boolean {
  const submodule = entry.submodule
  // A deleted gitlink is stageable in the parent even though there is no new submodule commit.
  return (
    entry.area === 'unstaged' &&
    entry.status !== 'deleted' &&
    !!submodule &&
    !submodule.commitChanged
  )
}

/** All staged rows may unstage, including conflicts; git reset HEAD safely mirrors the per-row action. */
export function getUnstageAllPaths(entries: readonly GitStatusEntry[]): string[] {
  return entries
    .filter((entry) => entry.area === 'staged' && !entry.submoduleRoot)
    .flatMap((entry) =>
      entry.status === 'renamed' && entry.oldPath ? [entry.path, entry.oldPath] : [entry.path]
    )
}

export type DiscardStagedResult = {
  /** Selected paths that also had unstaged changes: unstaged only, working copy left as is. */
  keptWorktreePaths: string[]
}

/** Hosts without staged discard ignore stagedPaths and return no receipt. */
export type DiscardStagedReceipt = DiscardStagedResult & { discardedStaged: true }

export type RefusedDiscard = { path: string; reason: string }

export type BulkDiscardResult = {
  /** Paths left untouched while the rest were discarded. */
  refused: RefusedDiscard[]
}

/** Older hosts reply without `refused`. */
export type BulkDiscardReply = Partial<DiscardStagedReceipt & BulkDiscardResult>

export type DiscardAllDeps = {
  /** Unstage the paths and discard the staged-only ones; paths that also have unstaged changes are kept. */
  discardStaged: (paths: string[]) => Promise<DiscardStagedResult>
  /** Optional bulk IPC; omission retains per-file behavior for older surfaces/tests. */
  discardMany?: (paths: string[]) => Promise<BulkDiscardResult>
  /** Discard a single path (restore from the index, or remove an untracked file). */
  discardOne: (path: string) => Promise<void>
  /** Report once per failure; callers must aggregate toasts instead of posting one per stuck file. */
  onError?: (error: unknown) => void
}

export type DiscardAllResult = {
  /** Paths the host discarded. */
  discarded: string[]
  /** Paths the host refused or could not discard. Best-effort: the others are still discarded. */
  failed: string[]
  /** Staged discard refused; never retry through ordinary discard. */
  aborted: boolean
  /** Staged paths that also had unstaged changes: unstaged, working copy kept. */
  kept: string[]
}

export async function runDiscardAllForArea(
  area: DiscardAllArea,
  paths: readonly string[],
  deps: DiscardAllDeps
): Promise<DiscardAllResult> {
  if (paths.length === 0) {
    return { discarded: [], failed: [], aborted: false, kept: [] }
  }

  if (area === 'staged') {
    try {
      const { keptWorktreePaths } = await deps.discardStaged([...paths])
      const kept = new Set(keptWorktreePaths)
      return {
        discarded: paths.filter((path) => !kept.has(path)),
        failed: [],
        aborted: false,
        kept: keptWorktreePaths
      }
    } catch (error) {
      deps.onError?.(error)
      return { discarded: [], failed: [], aborted: true, kept: [] }
    }
  }

  if (deps.discardMany) {
    try {
      const { refused } = await deps.discardMany([...paths])
      const refusedPaths = new Set(refused.map(({ path }) => path))
      for (const { reason } of refused) {
        deps.onError?.(new Error(reason))
      }
      return {
        discarded: paths.filter((path) => !refusedPaths.has(path)),
        failed: [...refusedPaths],
        aborted: false,
        kept: []
      }
    } catch {
      // Older SSH relays may lack bulk discard; fall back to the established per-file calls.
    }
  }

  const discarded: string[] = []
  const failed: string[] = []
  for (const path of paths) {
    try {
      await deps.discardOne(path)
      discarded.push(path)
    } catch (error) {
      failed.push(path)
      deps.onError?.(error)
    }
  }
  return { discarded, failed, aborted: false, kept: [] }
}
