// Keep start-failed/process-exited outcomes in memory beside start tokens; relaunch makes unbound panes restorable again.

export type PaneStartGuard = {
  /** Keep a restoring pane attachable without starting a process in a checkout being removed. */
  holdsPaneStart?: (workspace: string, tabId: string) => boolean
  /** Keep pending starts and live terminals attachable before their layout binding is written. */
  hasLiveStart?: (paneKey: string) => boolean
}

export type PaneOutcome = 'failed' | 'exited'

export type PaneOutcomes = Readonly<Record<string, PaneOutcome>>

/** What one apply changed; null clears the leaf's outcome. */
export type PaneOutcomeChanges = Readonly<Record<string, PaneOutcome | null>>

/** A bound terminal dropped by a close command, fenced by its removed pane's workspace and incarnation. */
export type LayoutStoppedPty = { ptyId: string; worktreeId: string; incarnationId?: string }

/** What the runtime does after applying: stop or start terminals. The reply never waits on them. */
export type LayoutEffects = {
  stopPtyIds: string[]
  stoppedPtys?: LayoutStoppedPty[]
  startPaneKeys: string[]
  /** A held restore leaves a sleeping agent available for an explicit wake. */
  heldPaneStart?: true
}

export function applyPaneOutcomeChanges(
  outcomes: PaneOutcomes,
  changes: PaneOutcomeChanges | undefined
): PaneOutcomes {
  if (!changes || Object.keys(changes).length === 0) {
    return outcomes
  }
  const next: Record<string, PaneOutcome> = { ...outcomes }
  for (const [leafId, outcome] of Object.entries(changes)) {
    if (outcome) {
      next[leafId] = outcome
    } else {
      delete next[leafId]
    }
  }
  return next
}
