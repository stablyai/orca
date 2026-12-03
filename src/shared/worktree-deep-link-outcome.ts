/** What main hands the window for an orca://worktree link it could not finish itself. */
export type WorktreeDeepLinkOutcome =
  | { kind: 'missing' }
  // A paired server's workspaces are known to the window, not to main.
  | { kind: 'server'; server: string; selector: string }
