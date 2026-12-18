export const PACK_INDEX_MAINTENANCE_COOLDOWN_MS = 60 * 60_000
export const PACK_INDEX_MAINTENANCE_FAILURE_COOLDOWN_MS = 30 * 60_000
export const PACK_REPACK_COOLDOWN_MS = 6 * 60 * 60_000
// Match Git's gc.logExpiry so a repo whose repack fails does not repeatedly strand temp packs.
export const PACK_REPACK_FAILURE_COOLDOWN_MS = 24 * 60 * 60_000

export type PackIndexMaintenanceOutcome =
  | 'written'
  | 'unchanged'
  | 'below_threshold'
  | 'opted_out'
  | 'protected'
  | 'probe_timed_out'
  | 'deferred'
  | 'failed'

export type PackRepackMaintenanceOutcome =
  | 'repacked'
  | 'repacked_unindexed'
  | 'no_progress'
  | 'below_severe_threshold'
  | 'below_threshold'
  | 'opted_out'
  | 'protected'
  | 'unsupported_git'
  | 'probe_timed_out'
  | 'deferred'
  | 'failed'
