import {
  SETTINGS_SYNC_PLATFORM_BUCKETS,
  type SettingsSyncCategories,
  type SettingsSyncClearsPayload,
  type SettingsSyncPayload,
  type SettingsSyncPlatformSettingsPayload
} from './settings-sync-types'
import { categoryForSyncKey, isPlainObject } from './settings-sync-allowlist'
import { isForbiddenSyncKey } from './settings-sync-forbidden'
import { isSyncKeyIgnored, stripIgnoredKeybindings } from './settings-sync-schemas'
export { isKeybindingActionIgnored, isSyncKeyIgnored } from './settings-sync-schemas'
export { isForbiddenSyncKey } from './settings-sync-forbidden'

export const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export const COMPOSITE_SETTINGS_KEYS = new Set([
  'notifications',
  'voice',
  'sourceControlAi',
  'commitMessageAi',
  'nativeChatAppearance',
  'nativeChatProviders',
  'terminalColorOverrides',
  'terminalColorOverridesLight'
])

export const COMPOSITE_UI_KEYS = new Set<string>()

export function safeOwn<T>(rec: Record<string, T> | undefined, key: string): T | undefined {
  if (!rec || PROTOTYPE_KEYS.has(key) || !Object.hasOwn(rec, key)) {
    return undefined
  }
  return rec[key]
}

export function setSafeProperty(
  target: Record<string, unknown>,
  key: string,
  value: unknown
): void {
  if (PROTOTYPE_KEYS.has(key)) {
    return
  }
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true
  })
}

export function stripPrototypeKeys(value: unknown, depth = 0, stripForbidden = false): unknown {
  if (depth > 16 || value === null || typeof value !== 'object') {
    return value
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripPrototypeKeys(item, depth + 1, stripForbidden))
  }
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) {
    if (PROTOTYPE_KEYS.has(k) || v === undefined) {
      continue
    }
    if (stripForbidden && isForbiddenSyncKey(k)) {
      continue
    }
    setSafeProperty(out, k, stripPrototypeKeys(v, depth + 1, stripForbidden))
  }
  return out
}

function canonicalizeValue(value: unknown, depth = 0): unknown {
  if (depth > 16 || value === null || typeof value !== 'object') {
    return value
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item, depth + 1))
  }
  const entries = Object.entries(value)
    .filter(([k, v]) => !PROTOTYPE_KEYS.has(k) && v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const out: Record<string, unknown> = {}
  for (const [k, v] of entries) {
    setSafeProperty(out, k, canonicalizeValue(v, depth + 1))
  }
  return out
}

export function canonicalizeSyncPayload(payload: SettingsSyncPayload): string {
  return JSON.stringify(canonicalizeValue(payload))
}

export function deepEqualSyncValue(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true
  }
  if (a === undefined || b === undefined) {
    return a === b
  }
  return JSON.stringify(canonicalizeValue(a)) === JSON.stringify(canonicalizeValue(b))
}

function filterClearsByCategories(
  clears: SettingsSyncClearsPayload | undefined,
  categories: SettingsSyncCategories,
  invert: boolean,
  keepUnknown = false
): SettingsSyncClearsPayload | undefined {
  if (!isPlainObject(clears)) {
    return undefined
  }
  const matchKey = (qualified: string, rawKey: string): boolean => {
    const cat = categoryForSyncKey(qualified)
    if (cat === null) {
      return keepUnknown && !isForbiddenSyncKey(rawKey)
    }
    return invert ? !categories[cat] : categories[cat]
  }
  const out: SettingsSyncClearsPayload = {}
  if (Array.isArray(clears.settings)) {
    const filtered = clears.settings.filter((k) => matchKey(`settings.${k}`, k))
    if (filtered.length > 0) {
      out.settings = [...new Set(filtered)].sort()
    }
  }
  if (Array.isArray(clears.ui)) {
    const filtered = clears.ui.filter((k) => matchKey(`ui.${k}`, k))
    if (filtered.length > 0) {
      out.ui = [...new Set(filtered)].sort()
    }
  }
  if (isPlainObject(clears.platformSettings)) {
    const psOut: NonNullable<SettingsSyncClearsPayload['platformSettings']> = {}
    for (const bucket of SETTINGS_SYNC_PLATFORM_BUCKETS) {
      const list = clears.platformSettings[bucket]
      if (!Array.isArray(list)) {
        continue
      }
      const filtered = list.filter((k) => matchKey(`platformSettings.${bucket}.${k}`, k))
      if (filtered.length > 0) {
        psOut[bucket] = [...new Set(filtered)].sort()
      }
    }
    if (Object.keys(psOut).length > 0) {
      out.platformSettings = psOut
    }
  }
  const includeKb = invert ? !categories.keybindings : categories.keybindings
  if (includeKb && isPlainObject(clears.keybindings)) {
    out.keybindings = clears.keybindings
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function filterPayloadByCategories(
  payload: SettingsSyncPayload | null | undefined,
  categories: SettingsSyncCategories,
  invert = false,
  options: { preserveUnknownOnInvert?: boolean } = {}
): SettingsSyncPayload {
  const keepUnknown = invert && options.preserveUnknownOnInvert === true
  const settingsOut: Record<string, unknown> = {}
  const rawSettings = isPlainObject(payload?.settings) ? payload.settings : {}
  for (const [key, value] of Object.entries(rawSettings)) {
    if (PROTOTYPE_KEYS.has(key) || value === undefined) {
      continue
    }
    const cat = categoryForSyncKey(`settings.${key}`)
    if (cat === null) {
      if (keepUnknown && !isForbiddenSyncKey(key)) {
        setSafeProperty(settingsOut, key, stripPrototypeKeys(value, 0, true))
      }
      continue
    }
    if (invert ? !categories[cat] : categories[cat]) {
      setSafeProperty(settingsOut, key, value)
    }
  }

  const uiOut: Record<string, unknown> = {}
  const rawUi = isPlainObject(payload?.ui) ? payload.ui : {}
  for (const [key, value] of Object.entries(rawUi)) {
    if (PROTOTYPE_KEYS.has(key) || value === undefined) {
      continue
    }
    const cat = categoryForSyncKey(`ui.${key}`)
    if (cat === null) {
      if (keepUnknown && !isForbiddenSyncKey(key)) {
        setSafeProperty(uiOut, key, stripPrototypeKeys(value, 0, true))
      }
      continue
    }
    if (invert ? !categories[cat] : categories[cat]) {
      setSafeProperty(uiOut, key, value)
    }
  }

  const platformOut: SettingsSyncPlatformSettingsPayload = {}
  const rawPlatform = isPlainObject(payload?.platformSettings)
    ? payload.platformSettings
    : undefined
  if (rawPlatform) {
    for (const bucket of SETTINGS_SYNC_PLATFORM_BUCKETS) {
      const rec = rawPlatform[bucket]
      if (!isPlainObject(rec)) {
        continue
      }
      const bucketOut: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(rec)) {
        if (PROTOTYPE_KEYS.has(key) || value === undefined) {
          continue
        }
        const cat = categoryForSyncKey(`platformSettings.${bucket}.${key}`)
        if (cat === null) {
          if (keepUnknown && !isForbiddenSyncKey(key)) {
            setSafeProperty(bucketOut, key, stripPrototypeKeys(value, 0, true))
          }
          continue
        }
        if (invert ? !categories[cat] : categories[cat]) {
          setSafeProperty(bucketOut, key, value)
        }
      }
      if (Object.keys(bucketOut).length > 0) {
        platformOut[bucket] = bucketOut
      }
    }
  }

  const includeKb = invert ? !categories.keybindings : categories.keybindings
  const keybindingsOut =
    includeKb && isPlainObject(payload?.keybindings) ? payload.keybindings : undefined
  const clearsOut = filterClearsByCategories(payload?.clears, categories, invert, keepUnknown)

  return {
    settings: settingsOut,
    ...(Object.keys(uiOut).length > 0 ? { ui: uiOut } : {}),
    ...(Object.keys(platformOut).length > 0 ? { platformSettings: platformOut } : {}),
    ...(keybindingsOut ? { keybindings: keybindingsOut } : {}),
    ...(clearsOut ? { clears: clearsOut } : {})
  }
}

export function mergeClearLists(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined
): string[] | undefined {
  const combined = [...new Set([...(a ?? []), ...(b ?? [])])].sort()
  return combined.length > 0 ? combined : undefined
}

export function stripIgnoredFromPayload(
  payload: SettingsSyncPayload,
  ignored: ReadonlySet<string> | undefined,
  platform: (typeof SETTINGS_SYNC_PLATFORM_BUCKETS)[number] | null
): SettingsSyncPayload {
  if (!ignored || ignored.size === 0) {
    return payload
  }
  const settings: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(payload.settings)) {
    if (!isSyncKeyIgnored(ignored, 'settings', k)) {
      settings[k] = v
    }
  }
  const ui: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(payload.ui ?? {})) {
    if (!isSyncKeyIgnored(ignored, 'ui', k)) {
      ui[k] = v
    }
  }
  const platformSettings: SettingsSyncPlatformSettingsPayload = {}
  if (platform && payload.platformSettings?.[platform]) {
    const rec: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(payload.platformSettings[platform])) {
      if (!isSyncKeyIgnored(ignored, 'platformSettings', k, { platform })) {
        rec[k] = v
      }
    }
    if (Object.keys(rec).length > 0) {
      platformSettings[platform] = rec
    }
  }
  const keybindings = stripIgnoredKeybindings(payload.keybindings, ignored)
  return {
    settings,
    ...(Object.keys(ui).length > 0 ? { ui } : {}),
    ...(Object.keys(platformSettings).length > 0 ? { platformSettings } : {}),
    ...(keybindings ? { keybindings } : {})
  }
}
