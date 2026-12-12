import {
  SETTINGS_SYNC_CATEGORIES,
  SETTINGS_SYNC_KEYBINDING_BUCKETS,
  SETTINGS_SYNC_PLATFORM_BUCKETS,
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
import type { KeybindingOverrides } from '../keybindings/types'
import { findKeybindingConflicts } from '../keybindings/formatting'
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
import { normalizeRawKeybindingBucket, toKeybindingOverrides } from './settings-sync-semantic-merge'
import {
  formatFieldPathId,
  isOtherOsKeybindingBucket,
  labelForFieldPath
} from './settings-sync-labels'

function classifyDiffKind(
  localValue: unknown,
  remoteValue: unknown,
  baseValue: unknown,
  hasBase: boolean
): 'local-only' | 'remote-only' | 'conflict' {
  if (hasBase) {
    const localChanged = !deepEqualSyncValue(localValue, baseValue)
    const remoteChanged = !deepEqualSyncValue(remoteValue, baseValue)
    if (localChanged && !remoteChanged) {
      return 'local-only'
    }
    if (!localChanged && remoteChanged) {
      return 'remote-only'
    }
    return 'conflict'
  }
  return localValue === undefined
    ? 'remote-only'
    : remoteValue === undefined
      ? 'local-only'
      : 'conflict'
}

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
      kind: classifyDiffKind(localValue, remoteValue, baseValue, hasBase),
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
    // Upgrade independent keybinding additions that would collide on the same chord on any OS to explicit conflicts.
    const sigOf = (c: { binding: string; actionIds: readonly string[] }) =>
      `${c.binding}::${[...c.actionIds].sort().join(',')}`
    const collidingActions = new Set<string>()
    for (const targetPlatform of SETTINGS_SYNC_PLATFORM_BUCKETS) {
      const osBucket =
        targetPlatform === 'darwin' ? 'mac' : targetPlatform === 'win32' ? 'windows' : 'linux'
      const buildEffective = (kb: SettingsSyncPayload['keybindings']): KeybindingOverrides => ({
        ...toKeybindingOverrides(kb?.common),
        ...toKeybindingOverrides(kb?.[osBucket])
      })
      const localEff = buildEffective(localEnabled.keybindings)
      const remoteEff = buildEffective(remoteEnabled.keybindings)
      const preExisting = new Set([
        ...findKeybindingConflicts(targetPlatform, localEff).map(sigOf),
        ...findKeybindingConflicts(targetPlatform, remoteEff).map(sigOf)
      ])
      const candidates: KeybindingOverrides[] = [
        { ...remoteEff, ...localEff },
        { ...localEff, ...remoteEff }
      ]
      for (const candidate of candidates) {
        for (const collision of findKeybindingConflicts(targetPlatform, candidate)) {
          if (!preExisting.has(sigOf(collision))) {
            for (const actionId of collision.actionIds) {
              collidingActions.add(actionId)
            }
          }
        }
      }
    }
    if (collidingActions.size > 0) {
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i]!
        if (item.path.section === 'keybindings' && collidingActions.has(item.path.actionId)) {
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
