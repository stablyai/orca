export type TemporaryRecoveryArchiveStatus = {
  sampledAt: number
  bytes: number
  budgetBytes: number
  retentionDays: number
  pending: boolean
}

export const WORKSPACE_CLEANUP_PROFILE_STORAGE_CAPABILITY =
  'workspace-cleanup.profile-storage.v1' as const

export const WORKSPACE_CLEANUP_PROFILE_STORAGE_RECLAIM_CAPABILITY =
  'workspace-cleanup.profile-storage-reclaim.v1' as const

export const WORKSPACE_CLEANUP_PROFILE_STORAGE_EXTENDED_RECLAIM_CAPABILITY =
  'workspace-cleanup.profile-storage-reclaim.v2' as const

export type WorkspaceCleanupTemporaryPreview = {
  evaluatedAt: number
  candidates: { path: string; reason: 'idle' | 'chat-removed' | 'generated-output' }[]
  kept: number
  incomplete: boolean
  blocked?: { activeSessions: number; unverifiedSessions: number; retainedParks: number }
  recoveryArchive?: TemporaryRecoveryArchiveStatus
  retainedCheckouts?: { path: string; reason: string }[]
  retainedParks?: { path: string; originalPath: string; reason: string }[]
}

export type WorkspaceCleanupTemporaryJob = {
  id: string
  running: boolean
  startedAt: number
  finishedAt: number | null
  result: {
    removed: number
    failed: number
    incomplete?: boolean
    blocked?: { activeSessions: number; unverifiedSessions: number; retainedParks: number }
    recoveryArchive?: TemporaryRecoveryArchiveStatus
    retainedCheckouts?: { path: string; reason: string }[]
    retainedParks?: { path: string; originalPath: string; reason: string }[]
  } | null
  error: string | null
}

export type AgentStorageTotals = {
  referencedBytes: number
  uniqueAllocatedBytes: number
  skippedEntries: number
}

export type AgentStorageOverview = {
  stateDirectory: string
  totals: AgentStorageTotals
  entries: (AgentStorageTotals & { name: string })[]
  partial: boolean
  scannedEntries: number
  allocation: 'blocks' | 'file-size-fallback'
}

export type ProfileStorageVolume = {
  totalBytes: number
  freeBytes: number
  availableBytes: number
  sampledAt: number
}

export type WorkspaceCleanupProfileStorageStatus = {
  stateDirectory: string
  running: boolean
  scanId: string | null
  startedAt: number | null
  finishedAt: number | null
  result: (AgentStorageOverview & { measuredAt: number }) | null
  error: string | null
  volume: ProfileStorageVolume | null
  temporaryCleanup?: WorkspaceCleanupTemporaryJob | null
}
