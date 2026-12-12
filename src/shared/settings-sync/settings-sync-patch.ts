import type { GlobalSettings } from '../settings/global-settings-types'
import type { PersistedUIState } from '../orca-profiles/persisted-ui-state-types'
import type { TerminalCustomTheme } from '../terminal-themes/terminal-custom-themes'
import { normalizeTerminalLineHeight } from '../terminal/appearance/terminal-line-height-settings'
import { normalizeDesktopTerminalScrollbackRows } from '../terminal/replay/terminal-scrollback-policy'
import type {
  SettingsSyncCategories,
  SettingsSyncKeybindingsPayload,
  SettingsSyncPayload,
  SettingsSyncPlatformBucket
} from './settings-sync-types'
import {
  CLEARABLE_GLOBAL_SETTING_KEYS,
  CLEARABLE_PLATFORM_SETTING_KEYS,
  CLEARABLE_UI_SETTING_KEYS,
  getAllowlistSchemas,
  isPlainObject,
  isSyncKeyIgnored,
  PROTOTYPE_KEYS,
  readOwnField
} from './settings-sync-schemas'
import {
  isLocallyPinnedGlobalValue,
  isPortableTerminalThemeSelection,
  projectStatusBarUsageFormat,
  sanitizeCustomThemes,
  stableEqual
} from './settings-sync-sanitizers'
import { applyCompositeGlobalSetting, mergeKeybindingPatch } from './settings-sync-composite-patch'

export type LocalSyncPatch = {
  readonly settingsPatch: Partial<GlobalSettings>
  readonly uiPatch: Partial<PersistedUIState>
  readonly keybindingsPatch: SettingsSyncKeybindingsPayload | null
  readonly appliedKeys: string[]
  readonly skippedKeys: string[]
}

export function buildLocalPatchFromPayload(args: {
  remotePayload: SettingsSyncPayload
  currentSettings: GlobalSettings
  currentUi: PersistedUIState
  currentKeybindings?: SettingsSyncKeybindingsPayload | null
  categories: SettingsSyncCategories
  platform?: SettingsSyncPlatformBucket | null
  ignoredKeys?: ReadonlySet<string>
  /** True only for wholesale replace (`use-cloud` / backup restore); otherwise absence never deletes. */
  replaceAll?: boolean
}): LocalSyncPatch {
  const { globalRules, platformRules, uiRules } = getAllowlistSchemas()
  const ignored = args.ignoredKeys
  const settingsPatch: Record<string, unknown> = {}
  const uiPatch: Record<string, unknown> = {}
  const appliedKeys: string[] = []
  const skippedKeys: string[] = []

  const incomingSettings = isPlainObject(args.remotePayload.settings)
    ? args.remotePayload.settings
    : {}
  const clears = args.remotePayload.clears

  let incomingCustomThemes: TerminalCustomTheme[] | null = null
  if (
    args.categories.terminal &&
    !isSyncKeyIgnored(ignored, 'settings', 'terminalCustomThemes') &&
    Object.hasOwn(incomingSettings, 'terminalCustomThemes')
  ) {
    if (Array.isArray(incomingSettings.terminalCustomThemes)) {
      incomingCustomThemes = sanitizeCustomThemes(incomingSettings.terminalCustomThemes)
    } else {
      skippedKeys.push('settings.terminalCustomThemes')
    }
  }
  const availableCustomIds = new Set<string>(
    (incomingCustomThemes ?? args.currentSettings.terminalCustomThemes ?? []).map((t) => t.id)
  )

  for (const [key, value] of Object.entries(incomingSettings)) {
    const qKey = `settings.${key}`
    if (PROTOTYPE_KEYS.has(key) || !Object.hasOwn(globalRules, key)) {
      skippedKeys.push(qKey)
      continue
    }
    const rule = globalRules[key]!
    if (!args.categories[rule.category] || isSyncKeyIgnored(ignored, 'settings', key)) {
      skippedKeys.push(qKey)
      continue
    }
    if (isLocallyPinnedGlobalValue(key, readOwnField(args.currentSettings, key))) {
      skippedKeys.push(qKey)
      continue
    }
    if (
      applyCompositeGlobalSetting({
        key,
        value,
        currentSettings: args.currentSettings,
        settingsPatch,
        appliedKeys,
        skippedKeys,
        ignoredKeys: ignored
      })
    ) {
      continue
    }
    if (key === 'terminalCustomThemes') {
      if (
        incomingCustomThemes !== null &&
        !stableEqual(incomingCustomThemes, args.currentSettings.terminalCustomThemes ?? [])
      ) {
        settingsPatch.terminalCustomThemes = incomingCustomThemes
        appliedKeys.push(qKey)
      }
      continue
    }
    if (key === 'terminalThemeDark' || key === 'terminalThemeLight') {
      if (isPortableTerminalThemeSelection(value, availableCustomIds)) {
        if (readOwnField(args.currentSettings, key) !== value) {
          settingsPatch[key] = value
          appliedKeys.push(qKey)
        }
      } else {
        skippedKeys.push(qKey)
      }
      continue
    }
    const parsed = rule.schema.safeParse(value)
    if (!parsed.success) {
      skippedKeys.push(qKey)
      continue
    }
    const finalValue =
      key === 'terminalLineHeight'
        ? normalizeTerminalLineHeight(parsed.data)
        : key === 'terminalScrollbackRows'
          ? normalizeDesktopTerminalScrollbackRows(parsed.data)
          : parsed.data
    if (!stableEqual(readOwnField(args.currentSettings, key), finalValue)) {
      settingsPatch[key] = finalValue
      appliedKeys.push(qKey)
    }
  }

  const clearedGlobal = new Set(clears?.settings ?? [])
  for (const clearableKey of CLEARABLE_GLOBAL_SETTING_KEYS) {
    const rule = globalRules[clearableKey]
    if (
      !rule ||
      !args.categories[rule.category] ||
      isSyncKeyIgnored(ignored, 'settings', clearableKey)
    ) {
      continue
    }
    const shouldClear =
      (clearedGlobal.has(clearableKey) || args.replaceAll === true) &&
      !Object.hasOwn(incomingSettings, clearableKey)
    if (shouldClear && readOwnField(args.currentSettings, clearableKey) !== undefined) {
      settingsPatch[clearableKey] = undefined
      appliedKeys.push(`settings.${clearableKey}`)
    }
  }

  const platformBucket =
    args.platform ??
    (process.platform === 'darwin' || process.platform === 'win32' || process.platform === 'linux'
      ? process.platform
      : null)
  if (platformBucket) {
    const incomingPlatform = args.remotePayload.platformSettings?.[platformBucket]
    if (isPlainObject(incomingPlatform)) {
      for (const [key, value] of Object.entries(incomingPlatform)) {
        const qKey = `platformSettings.${platformBucket}.${key}`
        if (PROTOTYPE_KEYS.has(key) || !Object.hasOwn(platformRules, key)) {
          skippedKeys.push(qKey)
          continue
        }
        const rule = platformRules[key]!
        if (
          !args.categories[rule.category] ||
          isSyncKeyIgnored(ignored, 'platformSettings', key, { platform: platformBucket })
        ) {
          skippedKeys.push(qKey)
          continue
        }
        const parsed = rule.schema.safeParse(value)
        if (!parsed.success) {
          skippedKeys.push(qKey)
          continue
        }
        if (!stableEqual(readOwnField(args.currentSettings, key), parsed.data)) {
          settingsPatch[key] = parsed.data
          appliedKeys.push(qKey)
        }
      }
    }
    const clearedPlatform = new Set(clears?.platformSettings?.[platformBucket] ?? [])
    for (const clearableKey of CLEARABLE_PLATFORM_SETTING_KEYS) {
      const rule = platformRules[clearableKey]
      if (
        !rule ||
        !args.categories[rule.category] ||
        isSyncKeyIgnored(ignored, 'platformSettings', clearableKey, { platform: platformBucket })
      ) {
        continue
      }
      if (
        (clearedPlatform.has(clearableKey) || args.replaceAll === true) &&
        !(isPlainObject(incomingPlatform) && Object.hasOwn(incomingPlatform, clearableKey)) &&
        readOwnField(args.currentSettings, clearableKey) !== undefined
      ) {
        settingsPatch[clearableKey] = undefined
        appliedKeys.push(`platformSettings.${platformBucket}.${clearableKey}`)
      }
    }
  }

  const incomingUi = isPlainObject(args.remotePayload.ui) ? args.remotePayload.ui : {}
  for (const [key, value] of Object.entries(incomingUi)) {
    const qKey = `ui.${key}`
    if (PROTOTYPE_KEYS.has(key) || !Object.hasOwn(uiRules, key)) {
      skippedKeys.push(qKey)
      continue
    }
    const rule = uiRules[key]!
    if (!args.categories[rule.category] || isSyncKeyIgnored(ignored, 'ui', key)) {
      skippedKeys.push(qKey)
      continue
    }
    const normalizedVal =
      key === 'statusBarUsageFormat' ? projectStatusBarUsageFormat(value) : value
    const parsed = rule.schema.safeParse(normalizedVal)
    if (!parsed.success) {
      skippedKeys.push(qKey)
      continue
    }
    if (!stableEqual(readOwnField(args.currentUi, key), parsed.data)) {
      uiPatch[key] = parsed.data
      appliedKeys.push(qKey)
    }
  }

  const clearedUi = new Set(clears?.ui ?? [])
  for (const clearableKey of CLEARABLE_UI_SETTING_KEYS) {
    const rule = uiRules[clearableKey]
    if (!rule || !args.categories[rule.category] || isSyncKeyIgnored(ignored, 'ui', clearableKey)) {
      continue
    }
    const shouldClear =
      (clearedUi.has(clearableKey) || args.replaceAll === true) &&
      !Object.hasOwn(incomingUi, clearableKey)
    if (shouldClear && readOwnField(args.currentUi, clearableKey) !== undefined) {
      uiPatch[clearableKey] = undefined
      appliedKeys.push(`ui.${clearableKey}`)
    }
  }

  let keybindingsPatch: SettingsSyncKeybindingsPayload | null = null
  if (args.categories.keybindings && !ignored?.has('keybindings')) {
    const rawKb = args.remotePayload.keybindings
    if (rawKb === undefined || isPlainObject(rawKb)) {
      keybindingsPatch = mergeKeybindingPatch({
        remoteKb: rawKb,
        currentKb: args.currentKeybindings ?? undefined,
        kbClears: clears?.keybindings,
        ignoredKeys: ignored,
        replaceAll: args.replaceAll === true
      })
      if (keybindingsPatch !== null) {
        appliedKeys.push('keybindings')
      }
    } else {
      skippedKeys.push('keybindings')
    }
  }

  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Every key and value in settingsPatch was validated against GlobalSettings allowlist schemas.
    settingsPatch: settingsPatch as Partial<GlobalSettings>,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Every key and value in uiPatch was validated against PersistedUIState allowlist schemas.
    uiPatch: uiPatch as Partial<PersistedUIState>,
    keybindingsPatch,
    appliedKeys,
    skippedKeys
  }
}
