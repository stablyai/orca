// Hosts without this have no workspaceSpace.reclaimScan/reclaimApply: Space says they need an update.
export const SPACE_RECLAIM_RUNTIME_CAPABILITY = 'workspace-space.reclaim.v1' as const

export const SPACE_RECLAIM_RUNTIME_CAPABILITIES = [SPACE_RECLAIM_RUNTIME_CAPABILITY] as const
