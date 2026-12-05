const GB = 1024 ** 3

/** Same 10 GB floor as the disk notice: total Codex history at or above this warrants a suggestion. */
export const CODEX_HISTORY_NOTICE_BYTES = 10 * GB

export type CodexHistoryDiskUsageScope = 'total' | 'deletedWorkspaces'

/** Space Codex chat history takes on one host; each hard-linked rollout counts once. */
export type CodexHistoryDiskUsage = {
  bytes: number
  rollouts: number
  /** False when the walk hit its entry or time budget: sizes are then lower bounds. */
  complete: boolean
  /** Estimated bytes reclaimable from deleted workspaces; present for `deletedWorkspaces` reads. */
  freeableBytes?: number
}
