import {
  isWorkspaceCleanupHeadLanded,
  type WorkspaceCleanupMergeEvidence,
  type WorkspaceCleanupReason
} from './workspace-cleanup'

/** HEAD is clean relative to base (zero commits ahead) or matches a closed PR whose commits exist on the remote. */
export function isWorkspaceCleanupHeadSettledForBot(
  merge: WorkspaceCleanupMergeEvidence | undefined
): boolean {
  return (
    merge !== undefined &&
    (isWorkspaceCleanupHeadLanded(merge) ||
      merge.aheadOfDefault === 0 ||
      merge.closedReview?.containsHead === true)
  )
}

/** A dedicated bot-created worktree that finished cleanly (no-change/read-only, landed/merged, closed PR, or finished bot automation). */
export function getWorkspaceCleanupBotWorkspaceReasons(args: {
  dedicatedBotWorkerReleased: boolean
  dedicatedBotAutomationFinished: boolean
  merge: WorkspaceCleanupMergeEvidence | undefined
}): WorkspaceCleanupReason[] {
  if (args.dedicatedBotAutomationFinished) {
    return ['bot-workspace']
  }
  if (args.dedicatedBotWorkerReleased && isWorkspaceCleanupHeadSettledForBot(args.merge)) {
    return ['bot-workspace']
  }
  return []
}
