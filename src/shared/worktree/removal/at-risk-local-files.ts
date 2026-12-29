/** Git-ignored files and hidden tracked edits `git worktree remove` would delete that exist nowhere else (.env, local config). */
export type WorktreeAtRiskLocalFiles = {
  /** Files or whole ignored directories holding content the main checkout lacks. */
  count: number
  /** A few notable worktree-relative paths, `.env*` first; directories end in `/`. */
  samplePaths: string[]
  /** Sorted at-risk worktree-relative paths (up to path cap); absent on older hosts or compact summaries. */
  paths?: string[]
  /** Which of them are Git repositories holding work that is on no remote; absent when none or on older hosts. */
  repositories?: string[]
  /** False when a time or size cap or a failure cut the check short, so more files may be at risk. */
  complete: boolean
  /** Tracked edits are among them or could not be ruled out: uncommitted work, not ignored files. */
  trackedEdits?: true
  /** The checkout's orca.yaml names an Archive script its removal won't run; absent on older hosts. */
  archiveHookOnlyInCheckout?: true
}

export function hasWorktreeAtRiskLocalFiles(files: WorktreeAtRiskLocalFiles): boolean {
  return files.count > 0 || !files.complete
}
