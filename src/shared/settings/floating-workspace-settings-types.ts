/** Main-owned Floating Workspace rollout state; only the profile loader writes these. */
export type FloatingWorkspaceRolloutSettings = {
  /** One-shot migration flag for the floating-workspace default-on rollout; after migration an explicit off sticks. */
  floatingTerminalDefaultedForAllUsers?: boolean
  /** Frozen at first load: picks the default (on for existing profiles, off for new); its presence marks desktop. */
  floatingWorkspaceInSettings?: boolean
}
