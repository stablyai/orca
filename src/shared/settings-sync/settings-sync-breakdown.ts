import {
  SETTINGS_SYNC_CATEGORIES,
  SETTINGS_SYNC_KEYBINDING_BUCKETS,
  SETTINGS_SYNC_PLATFORM_BUCKETS,
  type SettingsSyncCategories,
  type SettingsSyncCategory,
  type SettingsSyncClearsPayload,
  type SettingsSyncKeybindingsPayload,
  type SettingsSyncPayload,
  type SettingsSyncPlatformBucket,
  type SettingsSyncPlatformSettingsPayload
} from './settings-sync-types'
import { isKeybindingActionId } from '../keybindings/definitions'
import { categoryForSyncKey, isPlainObject, toPlatformBucket } from './settings-sync-allowlist'
import {
  CLEARABLE_GLOBAL_SETTING_KEYS,
  CLEARABLE_PLATFORM_SETTING_KEYS,
  CLEARABLE_UI_SETTING_KEYS
} from './settings-sync-schemas'
import {
  canonicalizeSyncPayload,
  filterPayloadByCategories,
  isKeybindingActionIgnored,
  isSyncKeyIgnored,
  PROTOTYPE_KEYS
} from './settings-sync-canonical'

function mergeClearLists(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined
): string[] | undefined {
  const combined = [...new Set([...(a ?? []), ...(b ?? [])])].sort()
  return combined.length > 0 ? combined : undefined
}

export function buildUseLocalPayload(args: {
  local: SettingsSyncPayload
  remote: SettingsSyncPayload
  categories: SettingsSyncCategories
  platform?: SettingsSyncPlatformBucket | null
  ignoredKeys?: ReadonlySet<string>
}): SettingsSyncPayload {
  const currentPlatform = args.platform ?? toPlatformBucket(process.platform)
  const ignored = args.ignoredKeys
  const enabledLocal = filterPayloadByCategories(args.local, args.categories, false)
  const disabledRemote = filterPayloadByCategories(args.remote, args.categories, true, {
    preserveUnknownOnInvert: true
  })

  // Start from disabled/unknown remote, overlay enabled local, strip ignored keys from local before preserving remote.
  const settings: Record<string, unknown> = { ...disabledRemote.settings, ...enabledLocal.settings }
  const settingsClears: string[] = [...(disabledRemote.clears?.settings ?? [])]
  if (ignored && ignored.size > 0) {
    for (const key of Object.keys(settings)) {
      if (isSyncKeyIgnored(ignored, 'settings', key)) {
        delete settings[key]
      }
    }
    for (const [key, val] of Object.entries(args.remote.settings)) {
      if (!PROTOTYPE_KEYS.has(key) && isSyncKeyIgnored(ignored, 'settings', key)) {
        settings[key] = val
      }
    }
    for (const key of args.remote.clears?.settings ?? []) {
      if (isSyncKeyIgnored(ignored, 'settings', key)) {
        settingsClears.push(key)
      }
    }
  }
  // Emit clear tombstones for in-scope clearable settings that existed on remote (or were already cleared)
  // and are absent from local, so other computers clear them instead of resurrecting stale values.
  for (const key of CLEARABLE_GLOBAL_SETTING_KEYS) {
    const cat = categoryForSyncKey(`settings.${key}`)
    if (!cat || !args.categories[cat] || isSyncKeyIgnored(ignored, 'settings', key)) {
      continue
    }
    if (
      !Object.hasOwn(settings, key) &&
      (Object.hasOwn(args.remote.settings, key) || args.remote.clears?.settings?.includes(key))
    ) {
      settingsClears.push(key)
    }
  }

  const ui: Record<string, unknown> = { ...disabledRemote.ui, ...enabledLocal.ui }
  const uiClears: string[] = [...(disabledRemote.clears?.ui ?? [])]
  if (ignored && ignored.size > 0) {
    for (const key of Object.keys(ui)) {
      if (isSyncKeyIgnored(ignored, 'ui', key)) {
        delete ui[key]
      }
    }
    for (const [key, val] of Object.entries(args.remote.ui ?? {})) {
      if (!PROTOTYPE_KEYS.has(key) && isSyncKeyIgnored(ignored, 'ui', key)) {
        ui[key] = val
      }
    }
    for (const key of args.remote.clears?.ui ?? []) {
      if (isSyncKeyIgnored(ignored, 'ui', key)) {
        uiClears.push(key)
      }
    }
  }
  for (const key of CLEARABLE_UI_SETTING_KEYS) {
    const cat = categoryForSyncKey(`ui.${key}`)
    if (!cat || !args.categories[cat] || isSyncKeyIgnored(ignored, 'ui', key)) {
      continue
    }
    if (
      !Object.hasOwn(ui, key) &&
      ((args.remote.ui && Object.hasOwn(args.remote.ui, key)) ||
        args.remote.clears?.ui?.includes(key))
    ) {
      uiClears.push(key)
    }
  }

  const platformSettings: SettingsSyncPlatformSettingsPayload = {}
  const platformClears: NonNullable<SettingsSyncClearsPayload['platformSettings']> = {}
  for (const bucket of SETTINGS_SYNC_PLATFORM_BUCKETS) {
    if (bucket !== currentPlatform) {
      if (isPlainObject(args.remote.platformSettings?.[bucket])) {
        const other = args.remote.platformSettings[bucket]
        if (other && Object.keys(other).length > 0) {
          platformSettings[bucket] = other
        }
      }
      const otherClears = mergeClearLists(args.remote.clears?.platformSettings?.[bucket], undefined)
      if (otherClears) {
        platformClears[bucket] = otherClears
      }
      continue
    }
    const mergedBucket: Record<string, unknown> = {
      ...disabledRemote.platformSettings?.[bucket],
      ...enabledLocal.platformSettings?.[bucket]
    }
    const bucketClears: string[] = [...(disabledRemote.clears?.platformSettings?.[bucket] ?? [])]
    if (ignored && ignored.size > 0) {
      for (const key of Object.keys(mergedBucket)) {
        if (isSyncKeyIgnored(ignored, 'platformSettings', key, { platform: bucket })) {
          delete mergedBucket[key]
        }
      }
      for (const [key, val] of Object.entries(args.remote.platformSettings?.[bucket] ?? {})) {
        if (
          !PROTOTYPE_KEYS.has(key) &&
          isSyncKeyIgnored(ignored, 'platformSettings', key, { platform: bucket })
        ) {
          mergedBucket[key] = val
        }
      }
      for (const key of args.remote.clears?.platformSettings?.[bucket] ?? []) {
        if (isSyncKeyIgnored(ignored, 'platformSettings', key, { platform: bucket })) {
          bucketClears.push(key)
        }
      }
    }
    for (const key of CLEARABLE_PLATFORM_SETTING_KEYS) {
      const cat = categoryForSyncKey(`platformSettings.${bucket}.${key}`)
      if (
        !cat ||
        !args.categories[cat] ||
        isSyncKeyIgnored(ignored, 'platformSettings', key, { platform: bucket })
      ) {
        continue
      }
      if (
        !Object.hasOwn(mergedBucket, key) &&
        ((args.remote.platformSettings?.[bucket] &&
          Object.hasOwn(args.remote.platformSettings[bucket], key)) ||
          args.remote.clears?.platformSettings?.[bucket]?.includes(key))
      ) {
        bucketClears.push(key)
      }
    }
    if (Object.keys(mergedBucket).length > 0) {
      platformSettings[bucket] = mergedBucket
    }
    const dedupBucketClears = mergeClearLists(bucketClears, undefined)
    if (dedupBucketClears) {
      platformClears[bucket] = dedupBucketClears
    }
  }

  let keybindings: SettingsSyncKeybindingsPayload | undefined
  let kbClears: SettingsSyncClearsPayload['keybindings'] | undefined
  if (!args.categories.keybindings || ignored?.has('keybindings')) {
    keybindings = args.remote.keybindings
    kbClears = args.remote.clears?.keybindings
  } else {
    const kbOut: SettingsSyncKeybindingsPayload = {}
    const kbClearsOut: NonNullable<SettingsSyncClearsPayload['keybindings']> = {}
    for (const bucket of SETTINGS_SYNC_KEYBINDING_BUCKETS) {
      const mergedBucket: Record<string, string[] | string | null> = {}
      const bucketClearList: string[] = []
      // Preserve unknown v(N+1) action IDs and per-action ignored/oversized bindings from remote.
      for (const [actionId, val] of Object.entries(args.remote.keybindings?.[bucket] ?? {})) {
        if (
          !PROTOTYPE_KEYS.has(actionId) &&
          (!isKeybindingActionId(actionId) || isKeybindingActionIgnored(ignored, bucket, actionId))
        ) {
          mergedBucket[actionId] = val
        }
      }
      for (const [actionId, val] of Object.entries(enabledLocal.keybindings?.[bucket] ?? {})) {
        if (
          !PROTOTYPE_KEYS.has(actionId) &&
          !isKeybindingActionIgnored(ignored, bucket, actionId)
        ) {
          mergedBucket[actionId] = val
        }
      }
      // Emit clear tombstones for known, non-ignored keybinding actions present on remote (or cleared) but absent on local.
      for (const actionId of Object.keys(args.remote.keybindings?.[bucket] ?? {})) {
        if (
          isKeybindingActionId(actionId) &&
          !isKeybindingActionIgnored(ignored, bucket, actionId) &&
          !Object.hasOwn(mergedBucket, actionId)
        ) {
          bucketClearList.push(actionId)
        }
      }
      for (const actionId of args.remote.clears?.keybindings?.[bucket] ?? []) {
        if (!Object.hasOwn(mergedBucket, actionId)) {
          bucketClearList.push(actionId)
        }
      }
      if (Object.keys(mergedBucket).length > 0) {
        kbOut[bucket] = mergedBucket
      }
      if (bucketClearList.length > 0) {
        kbClearsOut[bucket] = [...new Set(bucketClearList)].sort()
      }
    }
    keybindings = Object.keys(kbOut).length > 0 ? kbOut : undefined
    kbClears = Object.keys(kbClearsOut).length > 0 ? kbClearsOut : undefined
  }

  const clears: SettingsSyncClearsPayload = {}
  const finalSettingsClears = mergeClearLists(settingsClears, undefined)
  if (finalSettingsClears) {
    clears.settings = finalSettingsClears
  }
  const finalUiClears = mergeClearLists(uiClears, undefined)
  if (finalUiClears) {
    clears.ui = finalUiClears
  }
  if (Object.keys(platformClears).length > 0) {
    clears.platformSettings = platformClears
  }
  if (kbClears) {
    clears.keybindings = kbClears
  }

  return {
    settings,
    ...(Object.keys(ui).length > 0 ? { ui } : {}),
    ...(Object.keys(platformSettings).length > 0 ? { platformSettings } : {}),
    ...(keybindings ? { keybindings } : {}),
    ...(Object.keys(clears).length > 0 ? { clears } : {})
  }
}

export function estimatePayloadBreakdown(payload: SettingsSyncPayload): {
  byteSize: number
  keyCount: number
  byCategoryBytes: Record<SettingsSyncCategory, number>
} {
  const fullJson = canonicalizeSyncPayload(payload)
  const byteSize = new TextEncoder().encode(fullJson).byteLength
  const byCategoryBytes: Record<SettingsSyncCategory, number> = {
    appearance: 0,
    terminal: 0,
    editor: 0,
    agents: 0,
    workflows: 0,
    keybindings: 0
  }
  let keyCount = 0
  for (const cat of SETTINGS_SYNC_CATEGORIES) {
    const singleMask: SettingsSyncCategories = {
      appearance: cat === 'appearance',
      terminal: cat === 'terminal',
      editor: cat === 'editor',
      agents: cat === 'agents',
      workflows: cat === 'workflows',
      keybindings: cat === 'keybindings'
    }
    const slice = filterPayloadByCategories(payload, singleMask, false)
    const sliceJson = canonicalizeSyncPayload(slice)
    byCategoryBytes[cat] = new TextEncoder().encode(sliceJson).byteLength
    keyCount += Object.keys(slice.settings).length + Object.keys(slice.ui ?? {}).length
    for (const bucket of SETTINGS_SYNC_PLATFORM_BUCKETS) {
      keyCount += Object.keys(slice.platformSettings?.[bucket] ?? {}).length
    }
    if (cat === 'keybindings' && slice.keybindings) {
      for (const kb of Object.values(slice.keybindings)) {
        keyCount += Object.keys(kb ?? {}).length
      }
    }
  }
  return { byteSize, keyCount, byCategoryBytes }
}
