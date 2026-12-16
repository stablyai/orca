export type WorktreeCardDisplaySettings = {
  /** Experimental card: draw the details row (Card display items) under each name unless explicitly disabled. */
  worktreeCardDetailsRow?: boolean
  /** Minimal and PR focused cards: show the project icon mark on cards unless explicitly disabled. */
  worktreeCardProjectBadge?: boolean
  /** Minimal and PR focused cards: show the project name badge on line 2 when not grouped by project unless explicitly disabled. */
  worktreeCardProjectName?: boolean
  /** Minimal (v2) worktree card layout (when experimentalNewWorktreeCardStyle is on). */
  experimentalWorktreeCardV2?: boolean
  /** Main-owned cohort flag: existing profiles keep the Card style switcher; new profiles stay on Minimal (v2). */
  worktreeCardStyleInSettings?: boolean
  /** Compact worktree cards open the properties hover card on pointer rest; unset keeps it on. */
  compactWorktreeCardHover?: boolean
}
