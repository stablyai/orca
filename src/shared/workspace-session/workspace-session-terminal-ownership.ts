import type { Tab } from '../workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from './workspace-session-state-types'
import { worktreeIdentityKey } from '../worktree/id'

export function findUnifiedTerminalTabs(
  session: WorkspaceSessionState,
  worktreeId: string,
  tabId: string
): Tab[] {
  return (session.unifiedTabs?.[worktreeId] ?? []).filter(
    (tab) => tab.contentType === 'terminal' && (tab.entityId === tabId || tab.id === tabId)
  )
}

/** Whether this session holds the terminal tab, as a row or a unified tab. */
export function workspaceSessionListsTerminalTab(
  session: WorkspaceSessionState,
  worktreeId: string,
  tabId: string
): boolean {
  const identity = worktreeIdentityKey(worktreeId)
  return (
    Object.entries(session.tabsByWorktree).some(
      ([id, tabs]) => worktreeIdentityKey(id) === identity && tabs.some((tab) => tab.id === tabId)
    ) ||
    Object.keys(session.unifiedTabs ?? {}).some(
      (id) =>
        worktreeIdentityKey(id) === identity &&
        findUnifiedTerminalTabs(session, id, tabId).length > 0
    )
  )
}
