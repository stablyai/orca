import type { WorkspaceSessionPatch } from '../workspace-session/workspace-session-state-types'

/**
 * Global / runtime-owned session fields a non-main window must never overwrite (F4).
 * Main preserves them from its stored copy on a full save and drops them from patches.
 */
export const SECONDARY_PRESERVED_GLOBAL_FIELDS: readonly (keyof WorkspaceSessionPatch)[] = [
  'activeConnectionIdsAtShutdown',
  'remoteSessionIdsByTabId',
  'desktopRelayOwnerByTabId',
  'desktopRelayAdoptionVersion',
  'sleepingAgentSessionsByPaneKey',
  'terminalPtyIncarnationsByPaneKey',
  'terminalTopologyRevisionByRepoId',
  'terminalSurfaceTombstonesByPaneKey',
  'closedTerminalTabTombstonesByTabId',
  'closedTerminalPanesByPaneKey'
]
