export const SETTINGS_SYNC_SCHEMA_VERSION = 1

export const SETTINGS_SYNC_CATEGORIES = [
  'appearance',
  'terminal',
  'editor',
  'agents',
  'workflows',
  'keybindings'
] as const

export type SettingsSyncCategory = (typeof SETTINGS_SYNC_CATEGORIES)[number]

export type SettingsSyncCategories = Record<SettingsSyncCategory, boolean>

export const DEFAULT_SETTINGS_SYNC_CATEGORIES: SettingsSyncCategories = {
  appearance: true,
  terminal: true,
  editor: true,
  agents: true,
  workflows: true,
  keybindings: true
}

export const SETTINGS_SYNC_PLATFORMS = ['darwin', 'win32', 'linux', 'other'] as const
export type SettingsSyncPlatform = (typeof SETTINGS_SYNC_PLATFORMS)[number]

export const SETTINGS_SYNC_PLATFORM_BUCKETS = ['darwin', 'win32', 'linux'] as const
export type SettingsSyncPlatformBucket = (typeof SETTINGS_SYNC_PLATFORM_BUCKETS)[number]

export const SETTINGS_SYNC_KEYBINDING_BUCKETS = ['common', 'mac', 'windows', 'linux'] as const
export type SettingsSyncKeybindingBucketName = (typeof SETTINGS_SYNC_KEYBINDING_BUCKETS)[number]

export type SettingsSyncKeybindingValue = string | string[] | null
export type SettingsSyncKeybindingBucket = Record<string, SettingsSyncKeybindingValue>

export type SettingsSyncKeybindingsPayload = {
  common?: SettingsSyncKeybindingBucket
  mac?: SettingsSyncKeybindingBucket
  windows?: SettingsSyncKeybindingBucket
  linux?: SettingsSyncKeybindingBucket
}

export type SettingsSyncPlatformSettingsPayload = {
  darwin?: Record<string, unknown>
  win32?: Record<string, unknown>
  linux?: Record<string, unknown>
}

export type SettingsSyncClearsPayload = {
  settings?: string[]
  ui?: string[]
  platformSettings?: Partial<Record<SettingsSyncPlatformBucket, string[]>>
  keybindings?: Partial<Record<SettingsSyncKeybindingBucketName, string[]>>
}

export type SettingsSyncPayload = {
  settings: Record<string, unknown>
  ui?: Record<string, unknown>
  platformSettings?: SettingsSyncPlatformSettingsPayload
  keybindings?: SettingsSyncKeybindingsPayload
  clears?: SettingsSyncClearsPayload
}

export type SettingsSyncCloudState = 'never_initialized' | 'active' | 'cleared' | 'corrupt'

export type SettingsSyncUpdatedBy = {
  clientId?: string | null
  machineLabel: string | null
  platform: SettingsSyncPlatform | null
}

export type SettingsSyncSnapshot = {
  schemaVersion: number
  syncGeneration: number
  revision: number
  contentHash: string
  updatedAt: number
  updatedBy: SettingsSyncUpdatedBy
  payload: SettingsSyncPayload
}

export type SettingsSyncStrategy =
  | 'merge-prefer-cloud'
  | 'merge-prefer-local'
  | 'use-cloud'
  | 'use-local'

export type SettingsSyncFieldPath =
  | { readonly section: 'settings'; readonly key: string; readonly subKey?: string }
  | { readonly section: 'ui'; readonly key: string }
  | {
      readonly section: 'platformSettings'
      readonly platform: SettingsSyncPlatformBucket
      readonly key: string
    }
  | {
      readonly section: 'keybindings'
      readonly bucket: SettingsSyncKeybindingBucketName
      readonly actionId: string
    }

export type SettingsSyncDiffItem = {
  id: string
  path: SettingsSyncFieldPath
  category: SettingsSyncCategory
  label: string
  localValue: unknown
  remoteValue: unknown
  baseValue?: unknown
  kind: 'local-only' | 'remote-only' | 'conflict'
  isOtherOsKeybinding?: boolean
}

export type SettingsSyncDiffSummary = {
  totalDifferences: number
  byCategory: Record<SettingsSyncCategory, number>
  sampleKeys: string[]
  items: SettingsSyncDiffItem[]
  thisOsKeybindingDiffs: number
  otherOsKeybindingDiffs: number
  remoteUpdatedAt: number | null
  remoteUpdatedBy: SettingsSyncUpdatedBy | null
}

export type SettingsSyncPendingChoice = {
  remoteSyncGeneration: number
  remoteRevision: number
  localFingerprint: string
  isLocalPristine: boolean
  diff: SettingsSyncDiffSummary
}

export type SettingsSyncConflictChoice = 'local' | 'cloud'

export type SettingsSyncConflictItem = {
  id: string
  path: SettingsSyncFieldPath
  category: SettingsSyncCategory
  label: string
  localValue: unknown
  remoteValue: unknown
  baseValue?: unknown
  isKeybindingCollision?: boolean
}

export type SettingsSyncPendingConflicts = {
  detectedAt: number
  remoteSyncGeneration: number
  remoteRevision: number
  localFingerprint: string
  items: SettingsSyncConflictItem[]
}

export type SettingsSyncHistoryEntry = {
  schemaVersion: number
  syncGeneration: number
  revision: number
  contentHash: string
  updatedAt: number
  updatedBy: SettingsSyncUpdatedBy
  byteSize: number
}

export type SettingsSyncBackupSummary = {
  id: string
  createdAt: number
  revision: number
  syncGeneration: number
  reason: 'pre-pull' | 'pre-conflict' | 'pre-restore' | 'manual'
  pinned: boolean
  changedKeyCount: number
  categories: SettingsSyncCategories
}

export type SettingsSyncInspectResult = {
  byteSize: number
  maxBytes: number
  keyCount: number
  byCategoryBytes: Record<SettingsSyncCategory, number>
  payload: SettingsSyncPayload
}

export type SettingsSyncState =
  | 'account-required'
  | 'policy-disabled'
  | 'disabled'
  | 'paused'
  | 'idle'
  | 'syncing'
  | 'synced'
  | 'has-conflicts'
  | 'cleared-remotely'
  | 'offline'
  | 'error'

export type SettingsSyncStatus = {
  accountConnected: boolean
  accountConfigured: boolean
  accountEmail: string | null
  disabledByTeamPolicy: boolean
  enabled: boolean
  state: SettingsSyncState
  clientId: string
  deviceLabel: string | null
  categories: SettingsSyncCategories
  ignoredKeys: string[]
  lastSyncedAt: number | null
  lastSyncGeneration: number
  lastSyncedRevision: number
  lastRemoteUpdatedAt: number | null
  lastRemoteUpdatedBy: SettingsSyncUpdatedBy | null
  canUndoLastSync: boolean
  lastBackupAt: number | null
  backupCount: number
  errorMessage: string | null
  errorCode: string | null
  pendingFirstSyncChoice: SettingsSyncPendingChoice | null
  pendingConflicts: SettingsSyncPendingConflicts | null
  cloudSnapshotAvailable: boolean
  cloudSnapshotUpdatedAt: number | null
  cloudSnapshotUpdatedBy: SettingsSyncUpdatedBy | null
}

export type SettingsSyncActionResult = {
  ok: boolean
  status: SettingsSyncStatus
  appliedKeys?: string[]
  pushed?: boolean
  needsFirstSyncChoice?: boolean
  hasConflicts?: boolean
  error?: string
}

export const SETTINGS_SYNC_STATUS_CHANGED_CHANNEL = 'settingsSync:statusChanged'
