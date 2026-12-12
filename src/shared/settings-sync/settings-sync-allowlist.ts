import type { GlobalSettings } from '../settings/global-settings-types'
import type { PersistedUIState } from '../orca-profiles/persisted-ui-state-types'
import { normalizeTerminalLineHeight } from '../terminal/appearance/terminal-line-height-settings'
import { normalizeDesktopTerminalScrollbackRows } from '../terminal/replay/terminal-scrollback-policy'
import { normalizeComputerAwakeMode } from '../app-lifecycle/computer-awake-mode'
import type {
  SettingsSyncCategories,
  SettingsSyncCategory,
  SettingsSyncKeybindingsPayload,
  SettingsSyncPayload
} from './settings-sync-types'
import {
  getAllowlistSchemas,
  isPlainObject,
  PORTABLE_UI_SETTING_KEYS,
  readOwnField
} from './settings-sync-schemas'
import {
  isPortableTerminalThemeSelection,
  projectCommitMessageAi,
  projectNotifications,
  projectSourceControlAi,
  projectVoice,
  sanitizeCustomThemes,
  sanitizeKeybindingsPayload
} from './settings-sync-sanitizers'
import { buildLocalPatchFromPayload, type LocalSyncPatch } from './settings-sync-patch'

export {
  buildLocalPatchFromPayload,
  isPlainObject,
  PORTABLE_UI_SETTING_KEYS,
  sanitizeKeybindingsPayload,
  type LocalSyncPatch
}

export function extractPortablePayload(args: {
  settings: Partial<GlobalSettings>
  ui?: Partial<PersistedUIState>
  keybindings?: SettingsSyncKeybindingsPayload | null
  categories: SettingsSyncCategories
}): SettingsSyncPayload {
  const { globalRules, uiRules } = getAllowlistSchemas()
  const settingsOut: Record<string, unknown> = {}

  const sanitizedCustomThemes = args.categories.terminal
    ? sanitizeCustomThemes(args.settings.terminalCustomThemes)
    : []
  const customThemeIds = new Set(sanitizedCustomThemes.map((t) => t.id))

  for (const [key, rule] of Object.entries(globalRules)) {
    if (!args.categories[rule.category]) {
      continue
    }

    if (key === 'terminalCustomThemes') {
      // Always emit (even []) so deleting the last custom theme propagates instead of resurrecting.
      settingsOut.terminalCustomThemes = sanitizedCustomThemes
      continue
    }
    if (key === 'computerAwakeMode') {
      settingsOut.computerAwakeMode = normalizeComputerAwakeMode(
        args.settings.computerAwakeMode,
        args.settings.keepComputerAwakeWhileAgentsRun
      )
      continue
    }

    const rawValue = readOwnField(args.settings, key)
    if (rawValue === undefined) {
      continue
    }

    if (key === 'notifications') {
      const projected = projectNotifications(args.settings.notifications)
      if (projected) {
        settingsOut.notifications = projected
      }
      continue
    }
    if (key === 'voice') {
      const projected = projectVoice(args.settings.voice)
      if (projected) {
        settingsOut.voice = projected
      }
      continue
    }
    if (key === 'sourceControlAi') {
      const projected = projectSourceControlAi(args.settings.sourceControlAi)
      if (projected) {
        settingsOut.sourceControlAi = projected
      }
      continue
    }
    if (key === 'commitMessageAi') {
      const projected = projectCommitMessageAi(args.settings.commitMessageAi)
      if (projected) {
        settingsOut.commitMessageAi = projected
      }
      continue
    }
    if (key === 'terminalLineHeight') {
      settingsOut.terminalLineHeight = normalizeTerminalLineHeight(rawValue)
      continue
    }
    if (key === 'terminalScrollbackRows') {
      settingsOut.terminalScrollbackRows = normalizeDesktopTerminalScrollbackRows(rawValue)
      continue
    }
    if (key === 'terminalThemeDark' || key === 'terminalThemeLight') {
      if (isPortableTerminalThemeSelection(rawValue, customThemeIds)) {
        settingsOut[key] = rawValue
      }
      continue
    }
    const parsed = rule.schema.safeParse(rawValue)
    if (parsed.success) {
      settingsOut[key] = parsed.data
    }
  }

  const uiOut: Record<string, unknown> = {}
  if (args.ui) {
    for (const [key, rule] of Object.entries(uiRules)) {
      if (!args.categories[rule.category]) {
        continue
      }
      const rawValue = readOwnField(args.ui, key)
      if (rawValue === undefined) {
        continue
      }
      const parsed = rule.schema.safeParse(rawValue)
      if (parsed.success) {
        uiOut[key] = parsed.data
      }
    }
  }

  const keybindingsOut = args.categories.keybindings
    ? sanitizeKeybindingsPayload(args.keybindings)
    : undefined

  return {
    settings: settingsOut,
    ...(Object.keys(uiOut).length > 0 ? { ui: uiOut } : {}),
    ...(keybindingsOut ? { keybindings: keybindingsOut } : {})
  }
}

export function categoryForSyncKey(qualifiedKey: string): SettingsSyncCategory | null {
  if (qualifiedKey === 'keybindings' || qualifiedKey.startsWith('keybindings.')) {
    return 'keybindings'
  }
  const { globalRules, uiRules } = getAllowlistSchemas()
  if (qualifiedKey.startsWith('settings.')) {
    const root = qualifiedKey.slice('settings.'.length).split('.')[0] ?? ''
    if (!Object.hasOwn(globalRules, root)) {
      return null
    }
    return globalRules[root]!.category
  }
  if (qualifiedKey.startsWith('ui.')) {
    const root = qualifiedKey.slice('ui.'.length).split('.')[0] ?? ''
    if (!Object.hasOwn(uiRules, root)) {
      return null
    }
    return uiRules[root]!.category
  }
  return null
}
