import {
  SETTINGS_SYNC_KEYBINDING_BUCKETS,
  SETTINGS_SYNC_PLATFORM_BUCKETS,
  type SettingsSyncClearsPayload,
  type SettingsSyncConflictChoice,
  type SettingsSyncConflictItem,
  type SettingsSyncFieldPath,
  type SettingsSyncKeybindingsPayload,
  type SettingsSyncPlatformBucket
} from './settings-sync-types'
import { isKeybindingActionId } from '../keybindings/definitions'
import type { KeybindingOverrides } from '../keybindings/types'
import { findKeybindingConflicts } from '../keybindings/formatting'
import {
  deepEqualSyncValue,
  isKeybindingActionIgnored,
  PROTOTYPE_KEYS,
  safeOwn
} from './settings-sync-canonical'
import { normalizeRawKeybindingBucket, toKeybindingOverrides } from './settings-sync-semantic-merge'
import { formatFieldPathId, labelForFieldPath } from './settings-sync-labels'

export type MergeStats = {
  localChangedKeys: string[]
  remoteChangedKeys: string[]
  conflictKeys: string[]
  conflicts: SettingsSyncConflictItem[]
}

export function resolveConflictChoice(
  id: string,
  localValue: unknown,
  remoteValue: unknown,
  conflictPolicy: 'prefer-remote' | 'prefer-local',
  resolutions?: Readonly<Record<string, SettingsSyncConflictChoice>>
): unknown {
  const override = resolutions?.[id]
  if (override === 'local') {
    return localValue
  }
  if (override === 'cloud') {
    return remoteValue
  }
  return conflictPolicy === 'prefer-remote' ? remoteValue : localValue
}

function platformBucketToKbBucket(
  platform: SettingsSyncPlatformBucket
): 'mac' | 'windows' | 'linux' {
  if (platform === 'darwin') {
    return 'mac'
  }
  if (platform === 'win32') {
    return 'windows'
  }
  return 'linux'
}

export function mergeKeybindingsThreeWay(args: {
  base: SettingsSyncKeybindingsPayload | undefined
  local: SettingsSyncKeybindingsPayload | undefined
  remote: SettingsSyncKeybindingsPayload | undefined
  remoteClears?: SettingsSyncClearsPayload['keybindings']
  platform?: SettingsSyncPlatformBucket | null
  conflictPolicy: 'prefer-remote' | 'prefer-local'
  resolutions?: Readonly<Record<string, SettingsSyncConflictChoice>>
  ignoredKeys?: ReadonlySet<string>
  stats: MergeStats
}): {
  merged: SettingsSyncKeybindingsPayload | undefined
  mergedKnownOnly: SettingsSyncKeybindingsPayload | undefined
  clears: SettingsSyncClearsPayload['keybindings'] | undefined
} {
  if (args.ignoredKeys?.has('keybindings')) {
    return { merged: args.remote, mergedKnownOnly: args.local, clears: args.remoteClears }
  }
  const merged: SettingsSyncKeybindingsPayload = {}
  const mergedKnownOnly: SettingsSyncKeybindingsPayload = {}
  const clears: NonNullable<SettingsSyncClearsPayload['keybindings']> = {}

  for (const bucket of SETTINGS_SYNC_KEYBINDING_BUCKETS) {
    const bBucket = normalizeRawKeybindingBucket(args.base?.[bucket])
    const lBucket = normalizeRawKeybindingBucket(args.local?.[bucket])
    const rBucket = normalizeRawKeybindingBucket(args.remote?.[bucket])
    const rClearSet = new Set(args.remoteClears?.[bucket] ?? [])
    const allActions = Array.from(
      new Set([
        ...Object.keys(bBucket ?? {}),
        ...Object.keys(lBucket ?? {}),
        ...Object.keys(rBucket ?? {}),
        ...rClearSet
      ])
    ).sort()

    const outAll: Record<string, string[]> = {}
    const outKnown: Record<string, string[]> = {}
    const bucketClears: string[] = []

    for (const actionId of allActions) {
      if (PROTOTYPE_KEYS.has(actionId)) {
        continue
      }
      const bVal = safeOwn(bBucket, actionId)
      const lVal = safeOwn(lBucket, actionId)
      const rVal = rClearSet.has(actionId) ? undefined : safeOwn(rBucket, actionId)

      // Preserve unknown v(N+1) keybinding action IDs and their tombstones untouched on cloud.
      if (!isKeybindingActionId(actionId)) {
        if (rVal !== undefined) {
          outAll[actionId] = rVal
        } else if (rClearSet.has(actionId)) {
          bucketClears.push(actionId)
        }
        continue
      }

      const path: SettingsSyncFieldPath = { section: 'keybindings', bucket, actionId }
      const pathId = formatFieldPathId(path)
      // Preserve cloud state untouched for ignored or locally-oversized keybinding actions.
      if (isKeybindingActionIgnored(args.ignoredKeys, bucket, actionId)) {
        if (rVal !== undefined) {
          outAll[actionId] = rVal
        } else if (rClearSet.has(actionId)) {
          bucketClears.push(actionId)
        }
        continue
      }
      const localChanged = !deepEqualSyncValue(lVal, bVal)
      const remoteChanged = rClearSet.has(actionId)
        ? bVal !== undefined
        : !deepEqualSyncValue(rVal, bVal)
      const explicitResolution = args.resolutions?.[pathId]

      let chosen: string[] | undefined
      if (explicitResolution !== undefined) {
        chosen = explicitResolution === 'local' ? lVal : rVal
        if (localChanged) {
          args.stats.localChangedKeys.push(pathId)
        }
        if (remoteChanged) {
          args.stats.remoteChangedKeys.push(pathId)
        }
        if (chosen === undefined) {
          bucketClears.push(actionId)
        }
      } else if (!localChanged && !remoteChanged) {
        chosen = lVal ?? rVal
        if (chosen === undefined && rClearSet.has(actionId)) {
          bucketClears.push(actionId)
        }
      } else if (localChanged && !remoteChanged) {
        chosen = lVal
        args.stats.localChangedKeys.push(pathId)
        if (lVal === undefined && bVal !== undefined) {
          bucketClears.push(actionId)
        }
      } else if (!localChanged && remoteChanged) {
        chosen = rVal
        args.stats.remoteChangedKeys.push(pathId)
        if (rVal === undefined && rClearSet.has(actionId)) {
          bucketClears.push(actionId)
        }
      } else if (deepEqualSyncValue(lVal, rVal)) {
        chosen = lVal
        if (lVal === undefined) {
          bucketClears.push(actionId)
        }
      } else {
        args.stats.conflictKeys.push(pathId)
        args.stats.conflicts.push({
          id: pathId,
          path,
          category: 'keybindings',
          label: labelForFieldPath(path),
          localValue: lVal,
          remoteValue: rVal,
          baseValue: bVal
        })
        const resolved = resolveConflictChoice(
          pathId,
          lVal,
          rVal,
          args.conflictPolicy,
          args.resolutions
        )
        chosen = Array.isArray(resolved) ? resolved : undefined
        if (chosen === undefined) {
          bucketClears.push(actionId)
        }
      }

      if (chosen !== undefined) {
        outAll[actionId] = chosen
        outKnown[actionId] = chosen
      }
    }

    if (Object.keys(outAll).length > 0) {
      merged[bucket] = outAll
    }
    if (Object.keys(outKnown).length > 0) {
      mergedKnownOnly[bucket] = outKnown
    }
    if (bucketClears.length > 0) {
      clears[bucket] = [...new Set(bucketClears)].sort()
    }
  }

  // Detect cross-action chord collisions across ALL platforms against the complete outgoing payload
  // (including ignored cloud bindings and exposed common bindings when platform overrides are removed).
  if (Object.keys(merged).length > 0) {
    const sigOf = (c: { binding: string; actionIds: readonly string[] }) =>
      `${c.binding}::${[...c.actionIds].sort().join(',')}`
    const existingConflictIds = new Set(args.stats.conflictKeys)
    for (const targetPlatform of SETTINGS_SYNC_PLATFORM_BUCKETS) {
      const osBucket = platformBucketToKbBucket(targetPlatform)
      const buildEffective = (
        kb: SettingsSyncKeybindingsPayload | undefined
      ): KeybindingOverrides => ({
        ...toKeybindingOverrides(kb?.common),
        ...toKeybindingOverrides(kb?.[osBucket])
      })
      const preExisting = new Set([
        ...findKeybindingConflicts(targetPlatform, buildEffective(args.local)).map(sigOf),
        ...findKeybindingConflicts(targetPlatform, buildEffective(args.remote)).map(sigOf)
      ])
      const crossConflicts = findKeybindingConflicts(targetPlatform, buildEffective(merged))
      for (const collision of crossConflicts) {
        if (preExisting.has(sigOf(collision))) {
          continue
        }
        for (const actionId of collision.actionIds) {
          // Check both OS-specific and common buckets so removing an OS override that exposes a common collision is flagged.
          const candidateBuckets: ('common' | 'mac' | 'windows' | 'linux')[] = [osBucket, 'common']
          for (const bucket of candidateBuckets) {
            const lVal = safeOwn(normalizeRawKeybindingBucket(args.local?.[bucket]), actionId)
            const rVal = safeOwn(normalizeRawKeybindingBucket(args.remote?.[bucket]), actionId)
            const bVal = safeOwn(normalizeRawKeybindingBucket(args.base?.[bucket]), actionId)
            const path: SettingsSyncFieldPath = { section: 'keybindings', bucket, actionId }
            const pathId = formatFieldPathId(path)
            if (isKeybindingActionIgnored(args.ignoredKeys, bucket, actionId)) {
              continue
            }
            if (!deepEqualSyncValue(lVal, rVal)) {
              if (!existingConflictIds.has(pathId)) {
                existingConflictIds.add(pathId)
                args.stats.conflictKeys.push(pathId)
                args.stats.conflicts.push({
                  id: pathId,
                  path,
                  category: 'keybindings',
                  label: labelForFieldPath(path),
                  localValue: lVal,
                  remoteValue: rVal,
                  baseValue: bVal,
                  isKeybindingCollision: true
                })
              } else {
                const existing = args.stats.conflicts.find((c) => c.id === pathId)
                if (existing) {
                  existing.isKeybindingCollision = true
                }
              }
              break
            }
          }
        }
      }
    }
  }

  return {
    merged: Object.keys(merged).length > 0 ? merged : undefined,
    mergedKnownOnly: Object.keys(mergedKnownOnly).length > 0 ? mergedKnownOnly : undefined,
    clears: Object.keys(clears).length > 0 ? clears : undefined
  }
}
