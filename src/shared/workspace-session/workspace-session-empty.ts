import type { WorkspaceSessionState } from './workspace-session-state-types'

const SESSION_RECORD_FIELDS = [
  'tabsByWorktree',
  'terminalLayoutsByTabId',
  'openFilesByWorktree',
  'markdownFrontmatterVisible',
  'browserTabsByWorktree',
  'browserPagesByWorkspace',
  'clientHostedBrowserPagesByWorktree',
  'activeBrowserTabIdByWorktree',
  'activeFileIdByWorktree',
  'activeTabTypeByWorktree',
  'activeTabIdByWorktree',
  'unifiedTabs',
  'tabGroups',
  'tabGroupLayouts',
  'activeGroupIdByWorktree',
  'lastVisitedAtByWorktreeId',
  'defaultTerminalTabsAppliedByWorktreeId',
  'sleepingAgentSessionsByPaneKey',
  'closedTerminalTabTombstonesByTabId',
  'clientHostedBrowserCloseIntentsByEnvironment',
  'pairedTerminalTabCloseIntentsByEnvironment',
  'tabListChangedAtByWorktree'
] as const satisfies readonly (keyof WorkspaceSessionState)[]

function hasNonEmptyRecord(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length > 0
  )
}

/**
 * True when a session read carries no persisted state (e.g. `getDefaultWorkspaceSession()` for
 * an unpersisted/refused/unavailable host partition). Move-in must not wipe live tabs with it.
 */
export function isEmptyDefaultWorkspaceSession(
  session: WorkspaceSessionState | null | undefined
): boolean {
  if (!session) {
    return true
  }
  if (
    session.activeRepoId != null ||
    session.activeWorktreeId != null ||
    session.activeTabId != null ||
    session.activeWorkspaceKey != null ||
    session.activeWorkspaceExecutionHostId != null
  ) {
    return false
  }
  if (
    (session.browserUrlHistory?.length ?? 0) > 0 ||
    (session.workspaceDocHistory?.length ?? 0) > 0 ||
    (session.activeWorktreeIdsOnShutdown?.length ?? 0) > 0
  ) {
    return false
  }
  for (const field of SESSION_RECORD_FIELDS) {
    if (hasNonEmptyRecord(session[field])) {
      return false
    }
  }
  return true
}
