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

export type SettingsSyncKeybindingValue = string | string[] | null
export type SettingsSyncKeybindingBucket = Record<string, SettingsSyncKeybindingValue>

export type SettingsSyncKeybindingsPayload = {
  common?: SettingsSyncKeybindingBucket
  mac?: SettingsSyncKeybindingBucket
  windows?: SettingsSyncKeybindingBucket
  linux?: SettingsSyncKeybindingBucket
}

export type SettingsSyncPayload = {
  settings: Record<string, unknown>
  ui?: Record<string, unknown>
  keybindings?: SettingsSyncKeybindingsPayload
}

export type SettingsSyncUpdatedBy = {
  machineLabel: string | null
  platform: SettingsSyncPlatform | null
}

export type SettingsSyncSnapshot = {
  schemaVersion: number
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

export type SettingsSyncDiffSummary = {
  totalDifferences: number
  byCategory: Record<SettingsSyncCategory, number>
  sampleKeys: string[]
  remoteUpdatedAt: number | null
  remoteUpdatedBy: SettingsSyncUpdatedBy | null
}

export type SettingsSyncPendingChoice = {
  remoteRevision: number
  diff: SettingsSyncDiffSummary
}

export type SettingsSyncState =
  | 'account-required'
  | 'disabled'
  | 'idle'
  | 'syncing'
  | 'synced'
  | 'offline'
  | 'error'

export type SettingsSyncStatus = {
  accountConnected: boolean
  accountConfigured: boolean
  accountEmail: string | null
  enabled: boolean
  state: SettingsSyncState
  categories: SettingsSyncCategories
  lastSyncedAt: number | null
  lastSyncedRevision: number
  lastRemoteUpdatedAt: number | null
  lastRemoteUpdatedBy: SettingsSyncUpdatedBy | null
  canUndoLastSync: boolean
  lastBackupAt: number | null
  errorMessage: string | null
  errorCode: string | null
  pendingFirstSyncChoice: SettingsSyncPendingChoice | null
}

export type SettingsSyncActionResult = {
  ok: boolean
  status: SettingsSyncStatus
  appliedKeys?: string[]
  pushed?: boolean
  needsFirstSyncChoice?: boolean
  error?: string
}

export const SETTINGS_SYNC_STATUS_CHANGED_CHANNEL = 'settingsSync:statusChanged'
