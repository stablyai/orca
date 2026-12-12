import type { SettingsSyncCategories, SettingsSyncPayload } from './settings-sync-types'
import { categoryForSyncKey, isPlainObject } from './settings-sync-allowlist'

export const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export const COMPOSITE_SETTINGS_KEYS = new Set([
  'notifications',
  'voice',
  'sourceControlAi',
  'commitMessageAi'
])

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

/**
 * Strips any non-allowlisted keys and filters a payload to only the selected categories
 * (or only the disabled categories when `invert: true`).
 */
export function filterPayloadByCategories(
  payload: SettingsSyncPayload | null | undefined,
  categories: SettingsSyncCategories,
  invert = false
): SettingsSyncPayload {
  const settingsOut: Record<string, unknown> = {}
  const rawSettings = isPlainObject(payload?.settings) ? payload.settings : {}
  for (const [key, value] of Object.entries(rawSettings)) {
    if (PROTOTYPE_KEYS.has(key) || value === undefined) {
      continue
    }
    const cat = categoryForSyncKey(`settings.${key}`)
    if (cat === null) {
      continue
    }
    const include = invert ? !categories[cat] : categories[cat]
    if (include) {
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
      continue
    }
    const include = invert ? !categories[cat] : categories[cat]
    if (include) {
      setSafeProperty(uiOut, key, value)
    }
  }

  const includeKb = invert ? !categories.keybindings : categories.keybindings
  const keybindingsOut =
    includeKb && isPlainObject(payload?.keybindings) ? payload.keybindings : undefined

  return {
    settings: settingsOut,
    ...(Object.keys(uiOut).length > 0 ? { ui: uiOut } : {}),
    ...(keybindingsOut ? { keybindings: keybindingsOut } : {})
  }
}

/**
 * Builds the exact payload for `use-local` first-sync strategy: local values for every enabled
 * category combined with cloud values for disabled categories.
 */
export function buildUseLocalPayload(args: {
  local: SettingsSyncPayload
  remote: SettingsSyncPayload
  categories: SettingsSyncCategories
}): SettingsSyncPayload {
  const enabledLocal = filterPayloadByCategories(args.local, args.categories, false)
  const disabledRemote = filterPayloadByCategories(args.remote, args.categories, true)
  const settings = { ...disabledRemote.settings, ...enabledLocal.settings }
  const ui = { ...disabledRemote.ui, ...enabledLocal.ui }
  const keybindings = args.categories.keybindings
    ? enabledLocal.keybindings
    : disabledRemote.keybindings
  return {
    settings,
    ...(Object.keys(ui).length > 0 ? { ui } : {}),
    ...(keybindings ? { keybindings } : {})
  }
}
