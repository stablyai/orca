/** Main-owned Workspace board rollout state; only the profile loader writes it. */
export type WorkspaceBoardRolloutSettings = {
  /** Frozen at first load: existing profiles keep the Workspace board; new ones never see it. */
  workspaceBoardAvailable?: boolean
}

/**
 * Fail-open: only a profile the loader stamped as new hides the board, so a settings record
 * that lacks the stamp (a paired web client, an older host) keeps today's board.
 */
export function isWorkspaceBoardAvailable(
  settings: WorkspaceBoardRolloutSettings | null | undefined
): boolean {
  return settings?.workspaceBoardAvailable !== false
}
