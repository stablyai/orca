export type WorktreeCardDisplaySettings = {
  /** Experimental card: draw the details row (Card display items) under each name unless explicitly disabled. */
  worktreeCardDetailsRow?: boolean
  /** Minimal (v2) worktree card layout (when experimentalNewWorktreeCardStyle is on). */
  experimentalWorktreeCardV2?: boolean
  /** Main-owned cohort flag: existing profiles keep the Card style switcher; new profiles stay on Minimal (v2). */
  worktreeCardStyleInSettings?: boolean
  /** Marks sidebar workspace cards whose checkout has uncommitted changes; absent means on. */
  showWorktreeUncommittedChanges?: boolean
}
