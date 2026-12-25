import type { WorkspaceSessionState } from '../workspace-session/workspace-session-state-types'

/** The tabs of one workspace whose folder the host could not see at the move, sent once it can. */
export type OrcadStayedTabsImport = {
  migrationId: string
  /** The host's id of the workspace. */
  worktreeId: string
  session: WorkspaceSessionState
}

export type OrcadStayedTabNotTaken = {
  kind: 'file' | 'terminal' | 'browser'
  /** The file's path on the host, or the id of the tab as sent. */
  id: string
  /** `already-open`: the host shows this file; `has-own-tabs`: only files are added to such a workspace. */
  reason: 'already-open' | 'has-own-tabs'
}

export type OrcadStayedTabsImportResult = {
  /** `already-imported`: a repeat after a lost answer, so tabs closed since stay closed. */
  state: 'imported' | 'already-imported'
  /** Everything sent that the host left out. Absent when it can't say, as for a repeat. */
  notTaken?: OrcadStayedTabNotTaken[]
}
