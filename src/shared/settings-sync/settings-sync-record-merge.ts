import type {
  SettingsSyncCategory,
  SettingsSyncConflictChoice,
  SettingsSyncFieldPath,
  SettingsSyncPlatformBucket
} from './settings-sync-types'
import { categoryForSyncKey, isPlainObject } from './settings-sync-allowlist'
import {
  deepEqualSyncValue,
  isForbiddenSyncKey,
  isSyncKeyIgnored,
  PROTOTYPE_KEYS,
  safeOwn,
  setSafeProperty,
  stripPrototypeKeys
} from './settings-sync-canonical'
import { resolveConflictChoice, type MergeStats } from './settings-sync-keybinding-merge'
import {
  mergeCustomThemesThreeWay,
  mergeDictationTermsThreeWay,
  mergeStringSetThreeWay
} from './settings-sync-semantic-merge'
import { formatFieldPathId, labelForFieldPath } from './settings-sync-labels'

function recordConflict(
  stats: MergeStats,
  path: SettingsSyncFieldPath,
  category: SettingsSyncCategory,
  localValue: unknown,
  remoteValue: unknown,
  baseValue: unknown
): void {
  const id = formatFieldPathId(path)
  stats.conflictKeys.push(id)
  stats.conflicts.push({
    id,
    path,
    category,
    label: labelForFieldPath(path),
    localValue,
    remoteValue,
    baseValue
  })
}

export function mergeRecordThreeWay(args: {
  section: 'settings' | 'ui' | 'platformSettings'
  platform?: SettingsSyncPlatformBucket
  parentKey?: string
  base: Record<string, unknown> | undefined
  local: Record<string, unknown> | undefined
  remote: Record<string, unknown> | undefined
  conflictPolicy: 'prefer-remote' | 'prefer-local'
  resolutions?: Readonly<Record<string, SettingsSyncConflictChoice>>
  ignoredKeys?: ReadonlySet<string>
  clearableKeys?: ReadonlySet<string>
  remoteClears?: ReadonlySet<string>
  outClears?: string[]
  recurseKeys?: ReadonlySet<string>
  setMergeKeys?: ReadonlySet<string>
  stats: MergeStats
}): Record<string, unknown> {
  const keys = new Set<string>([
    ...Object.keys(args.base ?? {}),
    ...Object.keys(args.local ?? {}),
    ...Object.keys(args.remote ?? {}),
    ...(args.remoteClears ?? [])
  ])
  const out: Record<string, unknown> = {}

  for (const key of Array.from(keys).sort()) {
    if (PROTOTYPE_KEYS.has(key) || isForbiddenSyncKey(key)) {
      continue
    }
    const bVal = safeOwn(args.base, key)
    const lVal = safeOwn(args.local, key)
    const rVal = safeOwn(args.remote, key)
    const remoteCleared = !args.parentKey && args.remoteClears?.has(key) === true
    const path: SettingsSyncFieldPath =
      args.section === 'settings'
        ? args.parentKey
          ? { section: 'settings', key: args.parentKey, subKey: key }
          : { section: 'settings', key }
        : args.section === 'ui'
          ? { section: 'ui', key }
          : { section: 'platformSettings', platform: args.platform!, key }

    const pathId = formatFieldPathId(path)
    if (
      isSyncKeyIgnored(args.ignoredKeys, args.section, key, {
        platform: args.platform,
        parentKey: args.parentKey
      })
    ) {
      if (remoteCleared && args.clearableKeys?.has(key)) {
        args.outClears?.push(key)
      } else if (rVal !== undefined) {
        setSafeProperty(out, key, rVal)
      }
      continue
    }

    const cat =
      args.section === 'settings'
        ? categoryForSyncKey(`settings.${args.parentKey?.split('.')[0] ?? key}`)
        : args.section === 'ui'
          ? categoryForSyncKey(`ui.${key}`)
          : categoryForSyncKey(`platformSettings.${args.platform!}.${key}`)

    if (cat === null) {
      if (rVal !== undefined) {
        setSafeProperty(out, key, stripPrototypeKeys(rVal, 0, true))
      }
      continue
    }

    const explicitResolution = args.resolutions?.[pathId]
    const semantic =
      args.section === 'settings' && !args.parentKey && key === 'terminalCustomThemes'
        ? mergeCustomThemesThreeWay({
            base: bVal,
            local: lVal,
            remote: rVal,
            conflictPolicy: args.conflictPolicy,
            resolution: explicitResolution
          })
        : args.section === 'settings' && args.parentKey === 'voice' && key === 'dictationTerms'
          ? mergeDictationTermsThreeWay({
              base: bVal,
              local: lVal,
              remote: rVal,
              conflictPolicy: args.conflictPolicy,
              resolution: explicitResolution
            })
          : !args.parentKey && args.setMergeKeys?.has(key)
            ? mergeStringSetThreeWay({
                key,
                base: bVal,
                local: lVal,
                remote: rVal,
                conflictPolicy: args.conflictPolicy
              })
            : null

    if (semantic) {
      if (semantic.localChanged) {
        args.stats.localChangedKeys.push(pathId)
      }
      if (semantic.remoteChanged) {
        args.stats.remoteChangedKeys.push(pathId)
      }
      if (semantic.conflict) {
        recordConflict(args.stats, path, cat, lVal, rVal, bVal)
        // For keyed arrays, semantic.value preserves independently added items while resolving conflicting entries.
        const isKeyedArray =
          key === 'terminalCustomThemes' || (args.parentKey === 'voice' && key === 'dictationTerms')
        const chosen = isKeyedArray
          ? semantic.value
          : resolveConflictChoice(pathId, lVal, rVal, args.conflictPolicy, args.resolutions)
        if (chosen !== undefined) {
          setSafeProperty(out, key, chosen)
        }
      } else if (explicitResolution !== undefined) {
        const chosen = explicitResolution === 'local' ? lVal : rVal
        if (chosen !== undefined) {
          setSafeProperty(out, key, chosen)
        }
      } else if (semantic.value !== undefined) {
        setSafeProperty(out, key, semantic.value)
      }
      continue
    }

    const shouldRecurse =
      explicitResolution === undefined &&
      (args.recurseKeys?.has(key) ||
        (args.parentKey === 'sourceControlAi' &&
          (key === 'instructionsByOperation' || key === 'prCreationDefaults'))) &&
      (isPlainObject(bVal) || isPlainObject(lVal) || isPlainObject(rVal))

    if (shouldRecurse) {
      const mergedChild = mergeRecordThreeWay({
        section: args.section,
        platform: args.platform,
        parentKey: args.parentKey ? `${args.parentKey}.${key}` : key,
        base: isPlainObject(bVal) ? bVal : undefined,
        local: isPlainObject(lVal) ? lVal : undefined,
        remote: remoteCleared ? undefined : isPlainObject(rVal) ? rVal : undefined,
        conflictPolicy: args.conflictPolicy,
        resolutions: args.resolutions,
        ignoredKeys: args.ignoredKeys,
        stats: args.stats
      })
      if (Object.keys(mergedChild).length > 0) {
        setSafeProperty(out, key, mergedChild)
      } else if (
        args.clearableKeys?.has(key) &&
        (remoteCleared ||
          (isPlainObject(bVal) &&
            Object.keys(bVal).length > 0 &&
            (!isPlainObject(lVal) || Object.keys(lVal).length === 0)))
      ) {
        args.outClears?.push(key)
      }
      continue
    }

    const effectiveRemote = remoteCleared ? undefined : rVal
    const localChanged = !deepEqualSyncValue(lVal, bVal)
    const remoteChanged = remoteCleared ? bVal !== undefined : !deepEqualSyncValue(rVal, bVal)

    let chosen: unknown
    if (explicitResolution !== undefined) {
      chosen = explicitResolution === 'local' ? lVal : effectiveRemote
      if (localChanged) {
        args.stats.localChangedKeys.push(pathId)
      }
      if (remoteChanged) {
        args.stats.remoteChangedKeys.push(pathId)
      }
      if (chosen === undefined && args.clearableKeys?.has(key)) {
        args.outClears?.push(key)
      }
    } else if (!localChanged && !remoteChanged) {
      chosen = lVal ?? effectiveRemote
      if (chosen === undefined && remoteCleared && args.clearableKeys?.has(key)) {
        args.outClears?.push(key)
      }
    } else if (localChanged && !remoteChanged) {
      chosen = lVal
      args.stats.localChangedKeys.push(pathId)
      if (lVal === undefined && bVal !== undefined && args.clearableKeys?.has(key)) {
        args.outClears?.push(key)
      }
    } else if (!localChanged && remoteChanged) {
      chosen = effectiveRemote
      args.stats.remoteChangedKeys.push(pathId)
      if (effectiveRemote === undefined && remoteCleared && args.clearableKeys?.has(key)) {
        args.outClears?.push(key)
      }
    } else if (deepEqualSyncValue(lVal, effectiveRemote)) {
      chosen = lVal
      if (lVal === undefined && args.clearableKeys?.has(key)) {
        args.outClears?.push(key)
      }
    } else {
      recordConflict(args.stats, path, cat, lVal, effectiveRemote, bVal)
      chosen = resolveConflictChoice(
        pathId,
        lVal,
        effectiveRemote,
        args.conflictPolicy,
        args.resolutions
      )
      if (chosen === undefined && args.clearableKeys?.has(key)) {
        args.outClears?.push(key)
      }
    }

    if (chosen !== undefined) {
      setSafeProperty(out, key, chosen)
    }
  }
  return out
}
