export type WorktreeCardDisplaySettings = {
  /** Experimental card: draw the details row (Card display items) under each name unless explicitly disabled. */
  worktreeCardDetailsRow?: boolean
  /** Minimal (v2) worktree card layout (when experimentalNewWorktreeCardStyle is on). */
  experimentalWorktreeCardV2?: boolean
  /** Main-owned cohort flag. The Card style switcher no longer reads it; kept for older paired clients that still gate on it. */
  worktreeCardStyleInSettings?: boolean
}
