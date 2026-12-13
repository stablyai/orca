export type WorktreeChatAutoPinSettings = {
  /** Auto-pin chat tabs in Orca-created git worktrees and always confirm before closing them. Defaults off. */
  autoPinWorktreeChatTabs: boolean
  /** Chat session IDs manually unpinned while auto-pinning is enabled, so restarts do not re-pin them. */
  autoPinWorktreeChatUnpinnedSessionIds?: string[]
}
