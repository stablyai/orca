import {
  SETTINGS_SYNC_CATEGORIES,
  SETTINGS_SYNC_KEYBINDING_BUCKETS,
  type SettingsSyncCategories,
  type SettingsSyncCategory,
  type SettingsSyncDiffItem,
  type SettingsSyncDiffSummary,
  type SettingsSyncFieldPath,
  type SettingsSyncPayload,
  type SettingsSyncPlatformBucket,
  type SettingsSyncUpdatedBy
} from './settings-sync-types'
import { categoryForSyncKey, isPlainObject, toPlatformBucket } from './settings-sync-allowlist'
import { isKeybindingActionId } from '../keybindings/definitions'
import {
  COMPOSITE_SETTINGS_KEYS,
  COMPOSITE_UI_KEYS,
  deepEqualSyncValue,
  filterPayloadByCategories,
  isForbiddenSyncKey,
  isKeybindingActionIgnored,
  isSyncKeyIgnored,
  PROTOTYPE_KEYS,
  safeOwn
} from './settings-sync-canonical'
import { normalizeRawKeybindingBucket } from './settings-sync-semantic-merge'
import { mergeKeybindingsThreeWay, type MergeStats } from './settings-sync-keybinding-merge'
import {
  classifyDiffKind,
  formatFieldPathId,
  isOtherOsKeybindingBucket,
  labelForFieldPath
} from './settings-sync-labels'

export function diffSyncPayloads(args: {
  base?: SettingsSyncPayload | null
  local: SettingsSyncPayload
  remote: SettingsSyncPayload
  categories: SettingsSyncCategories
  platform?: SettingsSyncPlatformBucket | null
  ignoredKeys?: ReadonlySet<string>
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
  const items: SettingsSyncDiffItem[] = []
  let thisOsKeybindingDiffs = 0
  let otherOsKeybindingDiffs = 0

  const hasBase = Boolean(args.base)
  const currentPlatform = args.platform ?? toPlatformBucket(process.platform)
  const baseEnabled = args.base
    ? filterPayloadByCategories(args.base, args.categories, false)
    : null
  const localEnabled = filterPayloadByCategories(args.local, args.categories, false)
  const remoteEnabled = filterPayloadByCategories(args.remote, args.categories, false)

  const recordDiff = (
    path: SettingsSyncFieldPath,
    cat: SettingsSyncCategory,
    localValue: unknown,
    remoteValue: unknown,
    baseValue: unknown
  ) => {
    const id = formatFieldPathId(path)
    const isOtherOsKb =
      path.section === 'keybindings'
        ? isOtherOsKeybindingBucket(path.bucket, currentPlatform)
        : false
    if (path.section === 'keybindings') {
      if (isOtherOsKb) {
        otherOsKeybindingDiffs += 1
      } else {
        thisOsKeybindingDiffs += 1
      }
    }
    byCategory[cat] += 1
    items.push({
      id,
      path,
      category: cat,
      label: labelForFieldPath(path),
      localValue,
      remoteValue,
      kind: classifyDiffKind(id, path, localValue, remoteValue, baseValue, hasBase),
      ...(isOtherOsKb ? { isOtherOsKeybinding: true } : {})
    })
  }

  const diffRecords = (
    section: 'settings' | 'ui' | 'platformSettings',
    baseRec: Record<string, unknown> | undefined,
    localRec: Record<string, unknown> | undefined,
    remoteRec: Record<string, unknown> | undefined,
    recurseKeys?: ReadonlySet<string>,
    parentKey?: string
  ) => {
    const keys = new Set([...Object.keys(localRec ?? {}), ...Object.keys(remoteRec ?? {})])
    for (const key of Array.from(keys).sort()) {
      if (PROTOTYPE_KEYS.has(key) || isForbiddenSyncKey(key)) {
        continue
      }
      if (
        isSyncKeyIgnored(args.ignoredKeys, section, key, {
          platform: currentPlatform ?? undefined,
          parentKey
        })
      ) {
        continue
      }
      const bVal = safeOwn(baseRec, key)
      const lVal = safeOwn(localRec, key)
      const rVal = safeOwn(remoteRec, key)
      const shouldRecurse =
        (recurseKeys?.has(key) ||
          (section === 'settings' &&
            parentKey === 'sourceControlAi' &&
            (key === 'instructionsByOperation' || key === 'prCreationDefaults'))) &&
        (isPlainObject(lVal) || isPlainObject(rVal))
      if (shouldRecurse) {
        diffRecords(
          section,
          isPlainObject(bVal) ? bVal : undefined,
          isPlainObject(lVal) ? lVal : undefined,
          isPlainObject(rVal) ? rVal : undefined,
          undefined,
          parentKey ? `${parentKey}.${key}` : key
        )
        continue
      }
      if (deepEqualSyncValue(lVal, rVal)) {
        continue
      }
      const path: SettingsSyncFieldPath =
        section === 'settings'
          ? parentKey
            ? { section: 'settings', key: parentKey, subKey: key }
            : { section: 'settings', key }
          : section === 'ui'
            ? { section: 'ui', key }
            : { section: 'platformSettings', platform: currentPlatform!, key }
      const cat =
        section === 'settings'
          ? categoryForSyncKey(`settings.${parentKey?.split('.')[0] ?? key}`)
          : section === 'ui'
            ? categoryForSyncKey(`ui.${key}`)
            : categoryForSyncKey(`platformSettings.${currentPlatform!}.${key}`)
      if (cat !== null && args.categories[cat]) {
        recordDiff(path, cat, lVal, rVal, bVal)
      }
    }
  }

  diffRecords(
    'settings',
    baseEnabled?.settings,
    localEnabled.settings,
    remoteEnabled.settings,
    COMPOSITE_SETTINGS_KEYS
  )
  diffRecords('ui', baseEnabled?.ui, localEnabled.ui, remoteEnabled.ui, COMPOSITE_UI_KEYS)
  if (currentPlatform) {
    diffRecords(
      'platformSettings',
      baseEnabled?.platformSettings?.[currentPlatform],
      localEnabled.platformSettings?.[currentPlatform],
      remoteEnabled.platformSettings?.[currentPlatform]
    )
  }
  if (args.categories.keybindings && !args.ignoredKeys?.has('keybindings')) {
    for (const bucket of SETTINGS_SYNC_KEYBINDING_BUCKETS) {
      const bBucket = normalizeRawKeybindingBucket(baseEnabled?.keybindings?.[bucket])
      const lBucket = normalizeRawKeybindingBucket(localEnabled.keybindings?.[bucket])
      const rBucket = normalizeRawKeybindingBucket(remoteEnabled.keybindings?.[bucket])
      const actionIds = new Set([...Object.keys(lBucket ?? {}), ...Object.keys(rBucket ?? {})])
      for (const actionId of Array.from(actionIds).sort()) {
        if (
          !isKeybindingActionId(actionId) ||
          isKeybindingActionIgnored(args.ignoredKeys, bucket, actionId)
        ) {
          continue
        }
        const bVal = safeOwn(bBucket, actionId)
        const lVal = safeOwn(lBucket, actionId)
        const rVal = safeOwn(rBucket, actionId)
        if (!deepEqualSyncValue(lVal, rVal)) {
          recordDiff({ section: 'keybindings', bucket, actionId }, 'keybindings', lVal, rVal, bVal)
        }
      }
    }
    // Detect chord collisions using the exact bucket-level merge used by Apply, scoped to affected bucket+action IDs.
    const collidingPathIds = new Set<string>()
    for (const policy of ['prefer-remote', 'prefer-local'] as const) {
      const stats: MergeStats = {
        localChangedKeys: [],
        remoteChangedKeys: [],
        conflictKeys: [],
        conflicts: []
      }
      mergeKeybindingsThreeWay({
        base: baseEnabled?.keybindings,
        local: localEnabled.keybindings,
        remote: remoteEnabled.keybindings,
        remoteClears: args.remote.clears?.keybindings,
        platform: currentPlatform,
        conflictPolicy: policy,
        ignoredKeys: args.ignoredKeys,
        stats
      })
      for (const conflict of stats.conflicts) {
        if (conflict.isKeybindingCollision) {
          collidingPathIds.add(conflict.id)
        }
      }
    }
    if (collidingPathIds.size > 0) {
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i]!
        if (item.path.section === 'keybindings' && collidingPathIds.has(item.id)) {
          items[i] = { ...item, kind: 'conflict' }
        }
      }
    }
  }

  const totalDifferences = SETTINGS_SYNC_CATEGORIES.reduce((sum, cat) => sum + byCategory[cat], 0)
  return {
    totalDifferences,
    byCategory,
    sampleKeys: items.slice(0, 12).map((item) => item.id),
    items,
    thisOsKeybindingDiffs,
    otherOsKeybindingDiffs,
    remoteUpdatedAt: args.remoteUpdatedAt,
    remoteUpdatedBy: args.remoteUpdatedBy
  }
}
