export type WorktreeCardDisplaySettings = {
  /** Experimental card: draw the details row (Card display items) under each name unless explicitly disabled. */
  worktreeCardDetailsRow?: boolean
  /** Minimal and PR focused cards: show the project icon mark on cards unless explicitly disabled. */
  worktreeCardProjectBadge?: boolean
  /** Minimal and PR focused cards: show the project name badge on line 2 when not grouped by project unless explicitly disabled. */
  worktreeCardProjectName?: boolean
  /** All card styles: wash each card in its project's badge color. Off unless explicitly enabled. */
  worktreeCardProjectTint?: boolean
  /** Minimal (v2) worktree card layout (when experimentalNewWorktreeCardStyle is on). */
  experimentalWorktreeCardV2?: boolean
  /** Main-owned cohort flag: existing profiles keep the Card style switcher; new profiles stay on Minimal (v2). */
  worktreeCardStyleInSettings?: boolean
}
