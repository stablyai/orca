export type WorktreeCardDisplaySettings = {
  /** Experimental card: draw the details row (Card display items) under each name unless explicitly disabled. */
  worktreeCardDetailsRow?: boolean
  /** Minimal (v2) worktree card layout (when experimentalNewWorktreeCardStyle is on). */
  experimentalWorktreeCardV2?: boolean
  /** Minimal (v2) cards only: draw each workspace on one line, with tighter rows. Off unless true. */
  worktreeCardSingleLine?: boolean
  /** Main-owned cohort flag: existing profiles keep the Card style switcher; new profiles stay on Minimal (v2). */
  worktreeCardStyleInSettings?: boolean
}
