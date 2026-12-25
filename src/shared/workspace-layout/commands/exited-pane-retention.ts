// Single shared exit-retention rule used by Main and the workspace-layout transition model.

export type ExitedPaneRetentionFacts = {
  /** Proven process exit code (>= 0). Non-proven / negative codes are handled before calling this. */
  exitCode: number
  /** Whether the process ran on a local host (not SSH or a remote runtime server). */
  local: boolean
  /** Whether this runtime freshly spawned the process for its pane (not reattached/restored). */
  freshSpawn: boolean
  /** Whether real user driving input reached the process (excludes Orca launch/orchestration writes). */
  userInputSeen: boolean
  /** Whether Orca's own orchestration writes drove the process, so it is no newborn. */
  orchestrationInputSeen: boolean
  /** Whether this pane is the sole pane left in its tab. */
  solePane: boolean
  /** Whether a split pane qualifies as a silent newborn kept for diagnostics on exit code 0. */
  silentNewbornSplit: boolean
}

/**
 * Keep a proven-exited pane only when it was a fresh, untouched spawn whose failure or silent
 * newborn state should remain visible for diagnostics. Interactive exits after user input
 * (including `failing-cmd; exit` with `$? = 1`) and dead reattaches always retire cleanly.
 * A pane only Orca drove (a dispatched worker) is kept when it fails, and retires when it finishes.
 */
export function shouldKeepProvenExitedPane(facts: ExitedPaneRetentionFacts): boolean {
  if (facts.userInputSeen || !facts.freshSpawn) {
    return false
  }
  if (facts.local && facts.exitCode !== 0) {
    return true
  }
  if (facts.orchestrationInputSeen) {
    return false
  }
  return facts.solePane ? true : facts.silentNewbornSplit
}
