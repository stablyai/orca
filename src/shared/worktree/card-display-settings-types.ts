export type WorktreeCardDisplaySettings = {
  /** Experimental card: draw the details row (Card display items) under each name unless explicitly disabled. */
  worktreeCardDetailsRow?: boolean
  /** Minimal and PR focused: show project marks on cards and project headers unless disabled. */
  worktreeCardProjectBadge?: boolean
  /** PR focused: omit the idle workspace glyph, keeping activity, alerts and reviews. */
  worktreeCardHideIdleIcon?: boolean
  /** Show project names on cards unless explicitly disabled. */
  worktreeCardProjectName?: boolean
  /** Outside project groups, put the project name before the workspace title instead of in a badge. */
  worktreeCardProjectNameInTitle?: boolean
  /** Minimal (v2) worktree card layout (when experimentalNewWorktreeCardStyle is on). */
  experimentalWorktreeCardV2?: boolean
  /** Main-owned cohort flag: existing profiles keep the Card style switcher; new profiles stay on Minimal (v2). */
  worktreeCardStyleInSettings?: boolean
}
