import {
  SETTINGS_SYNC_CATEGORIES,
  type SettingsSyncCategories,
  type SettingsSyncCategory,
  type SettingsSyncDiffSummary,
  type SettingsSyncKeybindingBucket,
  type SettingsSyncKeybindingsPayload,
  type SettingsSyncPayload,
  type SettingsSyncUpdatedBy
} from './settings-sync-types'
import { categoryForSyncKey, isPlainObject } from './settings-sync-allowlist'
import {
  buildUseLocalPayload,
  canonicalizeSyncPayload,
  COMPOSITE_SETTINGS_KEYS,
  deepEqualSyncValue,
  filterPayloadByCategories,
  PROTOTYPE_KEYS,
  safeOwn,
  setSafeProperty
} from './settings-sync-canonical'

export {
  buildUseLocalPayload,
  canonicalizeSyncPayload,
  deepEqualSyncValue,
  filterPayloadByCategories
}

function mergeRecordThreeWay(
  prefix: string,
  base: Record<string, unknown> | undefined,
  local: Record<string, unknown> | undefined,
  remote: Record<string, unknown> | undefined,
  conflictPolicy: 'prefer-remote' | 'prefer-local',
  stats: {
    localChangedKeys: string[]
    remoteChangedKeys: string[]
    conflictKeys: string[]
  },
  recurseKeys?: ReadonlySet<string>
): Record<string, unknown> {
  const keys = new Set<string>([
    ...Object.keys(base ?? {}),
    ...Object.keys(local ?? {}),
    ...Object.keys(remote ?? {})
  ])
  const out: Record<string, unknown> = {}
  for (const key of Array.from(keys).sort()) {
    if (PROTOTYPE_KEYS.has(key)) {
      continue
    }
    const bVal = safeOwn(base, key)
    const lVal = safeOwn(local, key)
    const rVal = safeOwn(remote, key)
    const qualified = `${prefix}.${key}`

    if (
      recurseKeys?.has(key) &&
      (isPlainObject(bVal) || isPlainObject(lVal) || isPlainObject(rVal))
    ) {
      const mergedChild = mergeRecordThreeWay(
        qualified,
        isPlainObject(bVal) ? bVal : undefined,
        isPlainObject(lVal) ? lVal : undefined,
        isPlainObject(rVal) ? rVal : undefined,
        conflictPolicy,
        stats
      )
      if (Object.keys(mergedChild).length > 0) {
        setSafeProperty(out, key, mergedChild)
      }
      continue
    }

    const localChanged = !deepEqualSyncValue(lVal, bVal)
    const remoteChanged = !deepEqualSyncValue(rVal, bVal)

    let chosen: unknown
    if (!localChanged && !remoteChanged) {
      chosen = lVal
    } else if (localChanged && !remoteChanged) {
      chosen = lVal
      stats.localChangedKeys.push(qualified)
    } else if (!localChanged && remoteChanged) {
      chosen = rVal
      stats.remoteChangedKeys.push(qualified)
    } else if (deepEqualSyncValue(lVal, rVal)) {
      chosen = lVal
    } else {
      stats.conflictKeys.push(qualified)
      chosen = conflictPolicy === 'prefer-remote' ? rVal : lVal
    }

    if (chosen !== undefined) {
      setSafeProperty(out, key, chosen)
    }
  }
  return out
}

function mergeKeybindingsThreeWay(
  base: SettingsSyncKeybindingsPayload | undefined,
  local: SettingsSyncKeybindingsPayload | undefined,
  remote: SettingsSyncKeybindingsPayload | undefined,
  conflictPolicy: 'prefer-remote' | 'prefer-local',
  stats: {
    localChangedKeys: string[]
    remoteChangedKeys: string[]
    conflictKeys: string[]
  }
): SettingsSyncKeybindingsPayload | undefined {
  const buckets = ['common', 'mac', 'windows', 'linux'] as const
  const out: SettingsSyncKeybindingsPayload = {}
  for (const bucket of buckets) {
    const mergedRaw = mergeRecordThreeWay(
      `keybindings.${bucket}`,
      isPlainObject(base?.[bucket]) ? base[bucket] : undefined,
      isPlainObject(local?.[bucket]) ? local[bucket] : undefined,
      isPlainObject(remote?.[bucket]) ? remote[bucket] : undefined,
      conflictPolicy,
      stats
    )
    const merged: SettingsSyncKeybindingBucket = {}
    for (const [actionId, chords] of Object.entries(mergedRaw)) {
      if (
        Array.isArray(chords) &&
        chords.every((item): item is string => typeof item === 'string')
      ) {
        merged[actionId] = chords
      }
    }
    if (Object.keys(merged).length > 0) {
      out[bucket] = merged
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export type ThreeWayMergeResult = {
  readonly merged: SettingsSyncPayload
  readonly mergedEnabledOnly: SettingsSyncPayload
  readonly localChangedKeys: string[]
  readonly remoteChangedKeys: string[]
  readonly conflictKeys: string[]
  readonly shouldApplyToLocal: boolean
  readonly shouldPushToRemote: boolean
}

export function threeWayMergePayloads(args: {
  base: SettingsSyncPayload | null
  local: SettingsSyncPayload
  remote: SettingsSyncPayload
  categories: SettingsSyncCategories
  conflictPolicy: 'prefer-remote' | 'prefer-local'
}): ThreeWayMergeResult {
  const stats: {
    localChangedKeys: string[]
    remoteChangedKeys: string[]
    conflictKeys: string[]
  } = {
    localChangedKeys: [],
    remoteChangedKeys: [],
    conflictKeys: []
  }

  const baseEnabled = filterPayloadByCategories(args.base, args.categories, false)
  const localEnabled = filterPayloadByCategories(args.local, args.categories, false)
  const remoteEnabled = filterPayloadByCategories(args.remote, args.categories, false)
  const remoteDisabled = filterPayloadByCategories(args.remote, args.categories, true)

  const mergedEnabledSettings = mergeRecordThreeWay(
    'settings',
    baseEnabled.settings,
    localEnabled.settings,
    remoteEnabled.settings,
    args.conflictPolicy,
    stats,
    COMPOSITE_SETTINGS_KEYS
  )
  const mergedEnabledUi = mergeRecordThreeWay(
    'ui',
    baseEnabled.ui,
    localEnabled.ui,
    remoteEnabled.ui,
    args.conflictPolicy,
    stats
  )
  const mergedEnabledKeybindings = args.categories.keybindings
    ? mergeKeybindingsThreeWay(
        baseEnabled.keybindings,
        localEnabled.keybindings,
        remoteEnabled.keybindings,
        args.conflictPolicy,
        stats
      )
    : undefined

  const mergedEnabledOnly: SettingsSyncPayload = {
    settings: mergedEnabledSettings,
    ...(Object.keys(mergedEnabledUi).length > 0 ? { ui: mergedEnabledUi } : {}),
    ...(mergedEnabledKeybindings ? { keybindings: mergedEnabledKeybindings } : {})
  }

  const mergedSettings = { ...remoteDisabled.settings, ...mergedEnabledSettings }
  const mergedUi = { ...remoteDisabled.ui, ...mergedEnabledUi }
  const mergedKeybindings = args.categories.keybindings
    ? mergedEnabledKeybindings
    : remoteDisabled.keybindings

  const merged: SettingsSyncPayload = {
    settings: mergedSettings,
    ...(Object.keys(mergedUi).length > 0 ? { ui: mergedUi } : {}),
    ...(mergedKeybindings ? { keybindings: mergedKeybindings } : {})
  }

  const cleanRemote = {
    settings: { ...remoteDisabled.settings, ...remoteEnabled.settings },
    ...(Object.keys({ ...remoteDisabled.ui, ...remoteEnabled.ui }).length > 0
      ? { ui: { ...remoteDisabled.ui, ...remoteEnabled.ui } }
      : {}),
    ...((args.categories.keybindings ? remoteEnabled.keybindings : remoteDisabled.keybindings)
      ? {
          keybindings: args.categories.keybindings
            ? remoteEnabled.keybindings
            : remoteDisabled.keybindings
        }
      : {})
  }

  const shouldApplyToLocal =
    canonicalizeSyncPayload(mergedEnabledOnly) !== canonicalizeSyncPayload(localEnabled)
  const shouldPushToRemote =
    canonicalizeSyncPayload(merged) !== canonicalizeSyncPayload(cleanRemote)

  return {
    merged,
    mergedEnabledOnly,
    localChangedKeys: stats.localChangedKeys,
    remoteChangedKeys: stats.remoteChangedKeys,
    conflictKeys: stats.conflictKeys,
    shouldApplyToLocal,
    shouldPushToRemote
  }
}

export function diffSyncPayloads(args: {
  local: SettingsSyncPayload
  remote: SettingsSyncPayload
  categories: SettingsSyncCategories
  remoteUpdatedAt: number | null
  remoteUpdatedBy: SettingsSyncUpdatedBy | null
}): SettingsSyncDiffSummary {
  const byCategory: Record<SettingsSyncCategory, number> = {
    appearance: 0,
    terminal: 0,
    editor: 0,
    agents: 0,
    workflows: 0,
    keybindings: 0
  }
  const diffKeys: string[] = []

  const localEnabled = filterPayloadByCategories(args.local, args.categories, false)
  const remoteEnabled = filterPayloadByCategories(args.remote, args.categories, false)

  const recordDiff = (qualifiedKey: string) => {
    const cat = categoryForSyncKey(qualifiedKey)
    if (cat === null || !args.categories[cat]) {
      return
    }
    byCategory[cat] += 1
    diffKeys.push(qualifiedKey)
  }

  const diffRecords = (
    prefix: string,
    localRec: Record<string, unknown> | undefined,
    remoteRec: Record<string, unknown> | undefined,
    recurseKeys?: ReadonlySet<string>
  ) => {
    const keys = new Set([...Object.keys(localRec ?? {}), ...Object.keys(remoteRec ?? {})])
    for (const key of Array.from(keys).sort()) {
      if (PROTOTYPE_KEYS.has(key)) {
        continue
      }
      const lVal = safeOwn(localRec, key)
      const rVal = safeOwn(remoteRec, key)
      if (recurseKeys?.has(key) && (isPlainObject(lVal) || isPlainObject(rVal))) {
        diffRecords(
          `${prefix}.${key}`,
          isPlainObject(lVal) ? lVal : undefined,
          isPlainObject(rVal) ? rVal : undefined
        )
        continue
      }
      if (!deepEqualSyncValue(lVal, rVal)) {
        recordDiff(`${prefix}.${key}`)
      }
    }
  }

  diffRecords('settings', localEnabled.settings, remoteEnabled.settings, COMPOSITE_SETTINGS_KEYS)
  diffRecords('ui', localEnabled.ui, remoteEnabled.ui)
  if (args.categories.keybindings) {
    for (const bucket of ['common', 'mac', 'windows', 'linux'] as const) {
      diffRecords(
        `keybindings.${bucket}`,
        localEnabled.keybindings?.[bucket],
        remoteEnabled.keybindings?.[bucket]
      )
    }
  }

  const totalDifferences = SETTINGS_SYNC_CATEGORIES.reduce((sum, cat) => sum + byCategory[cat], 0)
  return {
    totalDifferences,
    byCategory,
    sampleKeys: diffKeys.slice(0, 12),
    remoteUpdatedAt: args.remoteUpdatedAt,
    remoteUpdatedBy: args.remoteUpdatedBy
  }
}
