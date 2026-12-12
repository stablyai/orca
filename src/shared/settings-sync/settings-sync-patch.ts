import type { GlobalSettings } from '../settings/global-settings-types'
import type { PersistedUIState } from '../orca-profiles/persisted-ui-state-types'
import type { TerminalCustomTheme } from '../terminal-themes/terminal-custom-themes'
import { normalizeTerminalLineHeight } from '../terminal/appearance/terminal-line-height-settings'
import { normalizeDesktopTerminalScrollbackRows } from '../terminal/replay/terminal-scrollback-policy'
import {
  computerAwakeSettingsForMode,
  normalizeComputerAwakeMode
} from '../app-lifecycle/computer-awake-mode'
import type {
  SettingsSyncCategories,
  SettingsSyncKeybindingsPayload,
  SettingsSyncPayload
} from './settings-sync-types'
import {
  CLEARABLE_GLOBAL_SETTING_KEYS,
  getAllowlistSchemas,
  isPlainObject,
  OPTIONAL_CLEARABLE_VOICE_KEYS,
  PORTABLE_VOICE_KEYS,
  PROTOTYPE_KEYS,
  readOwnField
} from './settings-sync-schemas'
import {
  isPortableTerminalThemeSelection,
  sanitizeCustomThemes,
  sanitizeKeybindingsPayload,
  stableEqual
} from './settings-sync-sanitizers'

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
}): LocalSyncPatch {
  const {
    notificationsPortableSchema,
    voicePortableSchema,
    sourceControlAiPortableSchema,
    commitMessageAiPortableSchema,
    globalRules,
    uiRules
  } = getAllowlistSchemas()
  const settingsPatch: Record<string, unknown> = {}
  const uiPatch: Record<string, unknown> = {}
  const appliedKeys: string[] = []
  const skippedKeys: string[] = []

  const incomingSettings = isPlainObject(args.remotePayload.settings)
    ? args.remotePayload.settings
    : {}

  let incomingCustomThemes: TerminalCustomTheme[] | null = null
  if (args.categories.terminal && Object.hasOwn(incomingSettings, 'terminalCustomThemes')) {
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
    if (PROTOTYPE_KEYS.has(key) || !Object.hasOwn(globalRules, key)) {
      skippedKeys.push(`settings.${key}`)
      continue
    }
    const rule = globalRules[key]!
    if (!args.categories[rule.category]) {
      skippedKeys.push(`settings.${key}`)
      continue
    }

    if (key === 'notifications') {
      const parsed = notificationsPortableSchema.safeParse(value)
      if (!parsed.success) {
        skippedKeys.push(`settings.${key}`)
        continue
      }
      const next = { ...args.currentSettings.notifications, ...parsed.data }
      if (!stableEqual(next, args.currentSettings.notifications)) {
        settingsPatch.notifications = next
        appliedKeys.push(`settings.${key}`)
      }
      continue
    }
    if (key === 'voice') {
      const parsed = voicePortableSchema.safeParse(value)
      if (!parsed.success) {
        skippedKeys.push(`settings.${key}`)
        continue
      }
      const next: Record<string, unknown> = { ...args.currentSettings.voice }
      for (const field of PORTABLE_VOICE_KEYS) {
        if (Object.hasOwn(parsed.data, field)) {
          next[field] = readOwnField(parsed.data, field)
        } else if (OPTIONAL_CLEARABLE_VOICE_KEYS.has(field)) {
          delete next[field]
        }
      }
      if (!stableEqual(next, args.currentSettings.voice)) {
        settingsPatch.voice = next
        appliedKeys.push(`settings.${key}`)
      }
      continue
    }
    if (key === 'sourceControlAi') {
      const parsed = sourceControlAiPortableSchema.safeParse(value)
      if (!parsed.success) {
        skippedKeys.push(`settings.${key}`)
        continue
      }
      const next = {
        ...args.currentSettings.sourceControlAi,
        ...parsed.data,
        ...(parsed.data.prCreationDefaults
          ? {
              prCreationDefaults: {
                ...args.currentSettings.sourceControlAi?.prCreationDefaults,
                ...parsed.data.prCreationDefaults
              }
            }
          : {})
      }
      if (!stableEqual(next, args.currentSettings.sourceControlAi)) {
        settingsPatch.sourceControlAi = next
        appliedKeys.push(`settings.${key}`)
      }
      continue
    }
    if (key === 'commitMessageAi') {
      const parsed = commitMessageAiPortableSchema.safeParse(value)
      if (!parsed.success) {
        skippedKeys.push(`settings.${key}`)
        continue
      }
      const next = { ...args.currentSettings.commitMessageAi, ...parsed.data }
      if (!stableEqual(next, args.currentSettings.commitMessageAi)) {
        settingsPatch.commitMessageAi = next
        appliedKeys.push(`settings.${key}`)
      }
      continue
    }
    if (key === 'terminalCustomThemes') {
      if (
        incomingCustomThemes !== null &&
        !stableEqual(incomingCustomThemes, args.currentSettings.terminalCustomThemes ?? [])
      ) {
        settingsPatch.terminalCustomThemes = incomingCustomThemes
        appliedKeys.push(`settings.${key}`)
      }
      continue
    }
    if (key === 'terminalThemeDark' || key === 'terminalThemeLight') {
      if (isPortableTerminalThemeSelection(value, availableCustomIds)) {
        if (readOwnField(args.currentSettings, key) !== value) {
          settingsPatch[key] = value
          appliedKeys.push(`settings.${key}`)
        }
      } else {
        skippedKeys.push(`settings.${key}`)
      }
      continue
    }
    if (key === 'terminalLineHeight') {
      const parsed = rule.schema.safeParse(value)
      if (!parsed.success) {
        skippedKeys.push(`settings.${key}`)
        continue
      }
      const normalized = normalizeTerminalLineHeight(parsed.data)
      if (readOwnField(args.currentSettings, key) !== normalized) {
        settingsPatch[key] = normalized
        appliedKeys.push(`settings.${key}`)
      }
      continue
    }
    if (key === 'terminalScrollbackRows') {
      const parsed = rule.schema.safeParse(value)
      if (!parsed.success) {
        skippedKeys.push(`settings.${key}`)
        continue
      }
      const normalized = normalizeDesktopTerminalScrollbackRows(parsed.data)
      if (readOwnField(args.currentSettings, key) !== normalized) {
        settingsPatch[key] = normalized
        appliedKeys.push(`settings.${key}`)
      }
      continue
    }
    if (key === 'computerAwakeMode') {
      const parsed = rule.schema.safeParse(value)
      if (!parsed.success) {
        skippedKeys.push(`settings.${key}`)
        continue
      }
      const paired = computerAwakeSettingsForMode(normalizeComputerAwakeMode(parsed.data))
      if (
        args.currentSettings.computerAwakeMode !== paired.computerAwakeMode ||
        args.currentSettings.keepComputerAwakeWhileAgentsRun !==
          paired.keepComputerAwakeWhileAgentsRun
      ) {
        settingsPatch.computerAwakeMode = paired.computerAwakeMode
        settingsPatch.keepComputerAwakeWhileAgentsRun = paired.keepComputerAwakeWhileAgentsRun
        appliedKeys.push('settings.computerAwakeMode')
      }
      continue
    }

    const parsed = rule.schema.safeParse(value)
    if (!parsed.success) {
      skippedKeys.push(`settings.${key}`)
      continue
    }
    if (!stableEqual(readOwnField(args.currentSettings, key), parsed.data)) {
      settingsPatch[key] = parsed.data
      appliedKeys.push(`settings.${key}`)
    }
  }

  for (const clearableKey of CLEARABLE_GLOBAL_SETTING_KEYS) {
    const rule = globalRules[clearableKey]
    if (!rule || !args.categories[rule.category]) {
      continue
    }
    if (
      !Object.hasOwn(incomingSettings, clearableKey) &&
      readOwnField(args.currentSettings, clearableKey) !== undefined
    ) {
      settingsPatch[clearableKey] = undefined
      appliedKeys.push(`settings.${clearableKey}`)
    }
  }

  const incomingUi = isPlainObject(args.remotePayload.ui) ? args.remotePayload.ui : {}
  for (const [key, value] of Object.entries(incomingUi)) {
    if (PROTOTYPE_KEYS.has(key) || !Object.hasOwn(uiRules, key)) {
      skippedKeys.push(`ui.${key}`)
      continue
    }
    const rule = uiRules[key]!
    if (!args.categories[rule.category]) {
      skippedKeys.push(`ui.${key}`)
      continue
    }
    const parsed = rule.schema.safeParse(value)
    if (!parsed.success) {
      skippedKeys.push(`ui.${key}`)
      continue
    }
    if (!stableEqual(readOwnField(args.currentUi, key), parsed.data)) {
      uiPatch[key] = parsed.data
      appliedKeys.push(`ui.${key}`)
    }
  }

  let keybindingsPatch: SettingsSyncKeybindingsPayload | null = null
  if (args.categories.keybindings) {
    const rawKb = args.remotePayload.keybindings
    if (rawKb === undefined || isPlainObject(rawKb)) {
      const targetKb = rawKb === undefined ? {} : (sanitizeKeybindingsPayload(rawKb) ?? {})
      const currentKb = sanitizeKeybindingsPayload(args.currentKeybindings) ?? {}
      if (!stableEqual(targetKb, currentKb)) {
        keybindingsPatch = targetKb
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
