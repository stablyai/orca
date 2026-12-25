import type { WorkspaceSessionState } from '../workspace-session/workspace-session-state-types'

/** The tabs of one workspace whose folder the host could not see at the move, sent once it can. */
export type OrcadStayedTabsImport = {
  migrationId: string
  /** The host's id of the workspace. */
  worktreeId: string
  session: WorkspaceSessionState
}

/** `already-imported`: a repeat after a lost answer, so tabs closed since stay closed. */
export type OrcadStayedTabsImportResult = { state: 'imported' | 'already-imported' }
