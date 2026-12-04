/** Settings that shape how Orca creates a new worktree, read on the host that runs the create. */
export type WorktreeCreationSettings = {
  refreshLocalBaseRefOnWorktreeCreate: boolean
  /** Permanently dismisses the suggestion to enable local base refresh. */
  localBaseRefSuggestionDismissed: boolean
  /** Off by default: a worktree Orca creates gets an agent's folder trust when that agent already trusts its main checkout. */
  inheritMainCheckoutTrustOnWorktreeCreate: boolean
}
