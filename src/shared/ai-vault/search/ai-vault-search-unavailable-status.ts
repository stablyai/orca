import type { AiVaultSearchStatus } from './ai-vault-search-types'

export function unavailableSessionSearchStatus(): AiVaultSearchStatus {
  return {
    enabled: false,
    phase: 'idle',
    filesIndexed: 0,
    filesDue: 0,
    filesFailed: 0,
    degradedRoots: [],
    lastReconcileAt: null,
    lastSweepCompletedAt: null,
    generation: 0
  }
}
