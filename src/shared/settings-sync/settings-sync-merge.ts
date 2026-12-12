import {
  SETTINGS_SYNC_KEYBINDING_BUCKETS,
  SETTINGS_SYNC_PLATFORM_BUCKETS,
  type SettingsSyncCategories,
  type SettingsSyncClearsPayload,
  type SettingsSyncConflictChoice,
  type SettingsSyncConflictItem,
  type SettingsSyncPayload,
  type SettingsSyncPlatformBucket,
  type SettingsSyncPlatformSettingsPayload
} from './settings-sync-types'
import { isPlainObject, toPlatformBucket } from './settings-sync-allowlist'
import {
  CLEARABLE_GLOBAL_SETTING_KEYS,
  CLEARABLE_PLATFORM_SETTING_KEYS,
  CLEARABLE_UI_SETTING_KEYS
} from './settings-sync-schemas'
import {
  canonicalizeSyncPayload,
  COMPOSITE_SETTINGS_KEYS,
  COMPOSITE_UI_KEYS,
  deepEqualSyncValue,
  filterPayloadByCategories,
  mergeClearLists,
  stripIgnoredFromPayload
} from './settings-sync-canonical'
import { buildUseLocalPayload, estimatePayloadBreakdown } from './settings-sync-breakdown'
import { diffSyncPayloads } from './settings-sync-diff'
import { mergeKeybindingsThreeWay, type MergeStats } from './settings-sync-keybinding-merge'
import { mergeRecordThreeWay } from './settings-sync-record-merge'
import {
  reconcileTaskProviderInvariants,
  repairDanglingCustomThemeSelections,
  SET_MERGE_SETTINGS_KEYS,
  SET_MERGE_UI_KEYS
} from './settings-sync-semantic-merge'

export {
  buildUseLocalPayload,
  canonicalizeSyncPayload,
  deepEqualSyncValue,
  diffSyncPayloads,
  estimatePayloadBreakdown,
  filterPayloadByCategories
}

export type ThreeWayMergeResult = {
  readonly merged: SettingsSyncPayload
  readonly mergedEnabledOnly: SettingsSyncPayload
  readonly localChangedKeys: string[]
  readonly remoteChangedKeys: string[]
  readonly conflictKeys: string[]
  readonly conflicts: SettingsSyncConflictItem[]
  readonly shouldApplyToLocal: boolean
  readonly shouldPushToRemote: boolean
}

function hasEffectiveLocalClear(
  clears: SettingsSyncClearsPayload | undefined,
  local: SettingsSyncPayload,
  platform: SettingsSyncPlatformBucket | null
): boolean {
  if (!clears) {
    return false
  }
  if (clears.settings?.some((k) => Object.hasOwn(local.settings, k))) {
    return true
  }
  if (clears.ui?.some((k) => local.ui && Object.hasOwn(local.ui, k))) {
    return true
  }
  if (
    platform &&
    clears.platformSettings?.[platform]?.some(
      (k) =>
        local.platformSettings?.[platform] && Object.hasOwn(local.platformSettings[platform], k)
    )
  ) {
    return true
  }
  if (clears.keybindings && local.keybindings) {
    for (const bucket of SETTINGS_SYNC_KEYBINDING_BUCKETS) {
      const list = clears.keybindings[bucket]
      const localBucket = local.keybindings[bucket]
      if (localBucket && list?.some((id) => Object.hasOwn(localBucket, id))) {
        return true
      }
    }
  }
  return false
}

export function threeWayMergePayloads(args: {
  base: SettingsSyncPayload | null
  local: SettingsSyncPayload
  remote: SettingsSyncPayload
  categories: SettingsSyncCategories
  conflictPolicy: 'prefer-remote' | 'prefer-local'
  platform?: SettingsSyncPlatformBucket | null
  ignoredKeys?: ReadonlySet<string>
  resolutions?: Readonly<Record<string, SettingsSyncConflictChoice>>
}): ThreeWayMergeResult {
  const stats: MergeStats = {
    localChangedKeys: [],
    remoteChangedKeys: [],
    conflictKeys: [],
    conflicts: []
  }
  const baseEnabled = filterPayloadByCategories(args.base, args.categories, false)
  const localEnabled = filterPayloadByCategories(args.local, args.categories, false)
  const remoteEnabled = filterPayloadByCategories(args.remote, args.categories, false)
  const remoteDisabledAndUnknown = filterPayloadByCategories(args.remote, args.categories, true, {
    preserveUnknownOnInvert: true
  })

  const settingsClears: string[] = []
  const mergedEnabledSettings = mergeRecordThreeWay({
    section: 'settings',
    base: baseEnabled.settings,
    local: localEnabled.settings,
    remote: remoteEnabled.settings,
    conflictPolicy: args.conflictPolicy,
    resolutions: args.resolutions,
    ignoredKeys: args.ignoredKeys,
    clearableKeys: CLEARABLE_GLOBAL_SETTING_KEYS,
    remoteClears: new Set(args.remote.clears?.settings ?? []),
    outClears: settingsClears,
    recurseKeys: COMPOSITE_SETTINGS_KEYS,
    setMergeKeys: SET_MERGE_SETTINGS_KEYS,
    stats
  })
  repairDanglingCustomThemeSelections(mergedEnabledSettings)
  reconcileTaskProviderInvariants(mergedEnabledSettings)

  const uiClears: string[] = []
  const mergedEnabledUi = mergeRecordThreeWay({
    section: 'ui',
    base: baseEnabled.ui,
    local: localEnabled.ui,
    remote: remoteEnabled.ui,
    conflictPolicy: args.conflictPolicy,
    resolutions: args.resolutions,
    ignoredKeys: args.ignoredKeys,
    clearableKeys: CLEARABLE_UI_SETTING_KEYS,
    remoteClears: new Set(args.remote.clears?.ui ?? []),
    outClears: uiClears,
    recurseKeys: COMPOSITE_UI_KEYS,
    setMergeKeys: SET_MERGE_UI_KEYS,
    stats
  })

  const currentPlatform = args.platform ?? toPlatformBucket(process.platform)
  const mergedEnabledPlatform: SettingsSyncPlatformSettingsPayload = {}
  const mergedAllPlatform: SettingsSyncPlatformSettingsPayload = {}
  const enabledPlatformClears: NonNullable<SettingsSyncClearsPayload['platformSettings']> = {}
  const allPlatformClears: NonNullable<SettingsSyncClearsPayload['platformSettings']> = {}

  for (const bucket of SETTINGS_SYNC_PLATFORM_BUCKETS) {
    const disabledRec = remoteDisabledAndUnknown.platformSettings?.[bucket]
    if (bucket === currentPlatform) {
      const bucketClears: string[] = []
      const mergedBucket = mergeRecordThreeWay({
        section: 'platformSettings',
        platform: bucket,
        base: baseEnabled.platformSettings?.[bucket],
        local: localEnabled.platformSettings?.[bucket],
        remote: remoteEnabled.platformSettings?.[bucket],
        conflictPolicy: args.conflictPolicy,
        resolutions: args.resolutions,
        ignoredKeys: args.ignoredKeys,
        clearableKeys: CLEARABLE_PLATFORM_SETTING_KEYS,
        remoteClears: new Set(args.remote.clears?.platformSettings?.[bucket] ?? []),
        outClears: bucketClears,
        stats
      })
      if (Object.keys(mergedBucket).length > 0) {
        mergedEnabledPlatform[bucket] = mergedBucket
      }
      const combined = { ...disabledRec, ...mergedBucket }
      if (Object.keys(combined).length > 0) {
        mergedAllPlatform[bucket] = combined
      }
      if (bucketClears.length > 0) {
        enabledPlatformClears[bucket] = [...new Set(bucketClears)].sort()
      }
      const combinedClears = mergeClearLists(
        remoteDisabledAndUnknown.clears?.platformSettings?.[bucket],
        bucketClears
      )
      if (combinedClears) {
        allPlatformClears[bucket] = combinedClears
      }
    } else {
      if (isPlainObject(args.remote.platformSettings?.[bucket])) {
        const otherOs = args.remote.platformSettings[bucket]
        if (otherOs && Object.keys(otherOs).length > 0) {
          mergedAllPlatform[bucket] = otherOs
        }
      }
      const otherClears = mergeClearLists(args.remote.clears?.platformSettings?.[bucket], undefined)
      if (otherClears) {
        allPlatformClears[bucket] = otherClears
      }
    }
  }

  const kbMerge = args.categories.keybindings
    ? mergeKeybindingsThreeWay({
        base: baseEnabled.keybindings,
        local: localEnabled.keybindings,
        remote: remoteEnabled.keybindings,
        remoteClears: args.remote.clears?.keybindings,
        platform: currentPlatform,
        conflictPolicy: args.conflictPolicy,
        resolutions: args.resolutions,
        ignoredKeys: args.ignoredKeys,
        stats
      })
    : {
        merged: remoteDisabledAndUnknown.keybindings,
        mergedKnownOnly: undefined,
        clears: remoteDisabledAndUnknown.clears?.keybindings
      }

  const enabledClears: SettingsSyncClearsPayload = {}
  if (settingsClears.length > 0) {
    enabledClears.settings = [...new Set(settingsClears)].sort()
  }
  if (uiClears.length > 0) {
    enabledClears.ui = [...new Set(uiClears)].sort()
  }
  if (Object.keys(enabledPlatformClears).length > 0) {
    enabledClears.platformSettings = enabledPlatformClears
  }
  if (args.categories.keybindings && !args.ignoredKeys?.has('keybindings') && kbMerge.clears) {
    enabledClears.keybindings = kbMerge.clears
  }

  const allClears: SettingsSyncClearsPayload = {}
  const allSettingsClears = mergeClearLists(
    remoteDisabledAndUnknown.clears?.settings,
    settingsClears
  )
  if (allSettingsClears) {
    allClears.settings = allSettingsClears
  }
  const allUiClears = mergeClearLists(remoteDisabledAndUnknown.clears?.ui, uiClears)
  if (allUiClears) {
    allClears.ui = allUiClears
  }
  if (Object.keys(allPlatformClears).length > 0) {
    allClears.platformSettings = allPlatformClears
  }
  if (kbMerge.clears) {
    allClears.keybindings = kbMerge.clears
  }

  const mergedEnabledNoClears: SettingsSyncPayload = {
    settings: mergedEnabledSettings,
    ...(Object.keys(mergedEnabledUi).length > 0 ? { ui: mergedEnabledUi } : {}),
    ...(Object.keys(mergedEnabledPlatform).length > 0
      ? { platformSettings: mergedEnabledPlatform }
      : {}),
    ...(kbMerge.mergedKnownOnly ? { keybindings: kbMerge.mergedKnownOnly } : {})
  }
  const mergedEnabledOnly: SettingsSyncPayload = {
    ...mergedEnabledNoClears,
    ...(Object.keys(enabledClears).length > 0 ? { clears: enabledClears } : {})
  }

  const mergedUi = { ...remoteDisabledAndUnknown.ui, ...mergedEnabledUi }
  const merged: SettingsSyncPayload = {
    settings: { ...remoteDisabledAndUnknown.settings, ...mergedEnabledSettings },
    ...(Object.keys(mergedUi).length > 0 ? { ui: mergedUi } : {}),
    ...(Object.keys(mergedAllPlatform).length > 0 ? { platformSettings: mergedAllPlatform } : {}),
    ...(kbMerge.merged ? { keybindings: kbMerge.merged } : {}),
    ...(Object.keys(allClears).length > 0 ? { clears: allClears } : {})
  }

  const cleanRemoteUi = { ...remoteDisabledAndUnknown.ui, ...remoteEnabled.ui }
  const cleanRemote: SettingsSyncPayload = {
    settings: { ...remoteDisabledAndUnknown.settings, ...remoteEnabled.settings },
    ...(Object.keys(cleanRemoteUi).length > 0 ? { ui: cleanRemoteUi } : {}),
    ...(args.remote.platformSettings && Object.keys(args.remote.platformSettings).length > 0
      ? { platformSettings: args.remote.platformSettings }
      : {}),
    ...(args.remote.keybindings ? { keybindings: args.remote.keybindings } : {}),
    ...(args.remote.clears ? { clears: args.remote.clears } : {})
  }

  const mergedComparable = stripIgnoredFromPayload(
    mergedEnabledNoClears,
    args.ignoredKeys,
    currentPlatform
  )
  const localComparable = stripIgnoredFromPayload(localEnabled, args.ignoredKeys, currentPlatform)
  const shouldApplyToLocal =
    canonicalizeSyncPayload(mergedComparable) !== canonicalizeSyncPayload(localComparable) ||
    hasEffectiveLocalClear(enabledClears, localComparable, currentPlatform)

  return {
    merged,
    mergedEnabledOnly,
    localChangedKeys: stats.localChangedKeys,
    remoteChangedKeys: stats.remoteChangedKeys,
    conflictKeys: stats.conflictKeys,
    conflicts: stats.conflicts,
    shouldApplyToLocal,
    shouldPushToRemote: canonicalizeSyncPayload(merged) !== canonicalizeSyncPayload(cleanRemote)
  }
}
