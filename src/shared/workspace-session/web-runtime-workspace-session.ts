import { getDefaultWorkspaceSession } from '../orca-profiles/constants'
import { isPersonWorkspaceKey } from '../workspace/identity/person-workspace-key'
import type { TerminalTab } from '../workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from './workspace-session-state-types'

function retainEmptiedWorkspaceRows(
  tabsByWorktree: WorkspaceSessionState['tabsByWorktree'] | undefined
): Record<string, TerminalTab[]> {
  if (!tabsByWorktree) {
    return {}
  }
  const retained: Record<string, TerminalTab[]> = {}
  for (const [worktreeId, tabs] of Object.entries(tabsByWorktree)) {
    if (!isPersonWorkspaceKey(worktreeId) && Array.isArray(tabs) && tabs.length === 0) {
      retained[worktreeId] = []
    }
  }
  return retained
}

export function sanitizeWebRuntimeWorkspaceSession(
  session: WorkspaceSessionState
): WorkspaceSessionState {
  const defaults = getDefaultWorkspaceSession()
  return {
    ...defaults,
    // Host supplies live tabs; browser-persisted handles replay stale selectors after re-pair or host restart.
    // Keep explicit empty rows so workspaces emptied on web stay empty after reload instead of re-seeding a terminal.
    tabsByWorktree: retainEmptiedWorkspaceRows(session.tabsByWorktree),
    activeRepoId: session.activeRepoId ?? null,
    activeWorktreeId: session.activeWorktreeId ?? null,
    browserUrlHistory: session.browserUrlHistory ?? defaults.browserUrlHistory,
    lastVisitedAtByWorktreeId: session.lastVisitedAtByWorktreeId
  }
}
