import type { GlobalSettings } from '../settings/global-settings-types'
import type { PersistedUIState } from '../orca-profiles/persisted-ui-state-types'
import { normalizeTerminalLineHeight } from '../terminal/appearance/terminal-line-height-settings'
import { normalizeDesktopTerminalScrollbackRows } from '../terminal/replay/terminal-scrollback-policy'
import {
  SETTINGS_SYNC_KEYBINDING_BUCKETS,
  type SettingsSyncCategories,
  type SettingsSyncCategory,
  type SettingsSyncKeybindingsPayload,
  type SettingsSyncPayload,
  type SettingsSyncPlatformBucket
} from './settings-sync-types'
import {
  getAllowlistSchemas,
  isKeybindingActionIgnored,
  isPlainObject,
  isSyncKeyIgnored,
  PORTABLE_UI_SETTING_KEYS,
  readOwnField
} from './settings-sync-schemas'
import {
  isLocallyPinnedGlobalValue,
  isPortableTerminalThemeSelection,
  projectCommitMessageAi,
  projectNativeChatAppearance,
  projectNativeChatProviders,
  projectNotifications,
  projectSourceControlAi,
  projectStatusBarUsageFormat,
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

export function toPlatformBucket(platform: string | undefined): SettingsSyncPlatformBucket | null {
  if (platform === 'darwin' || platform === 'win32' || platform === 'linux') {
    return platform
  }
  return null
}

export function extractPortablePayload(args: {
  settings: Partial<GlobalSettings>
  ui?: Partial<PersistedUIState>
  keybindings?: SettingsSyncKeybindingsPayload | null
  categories: SettingsSyncCategories
  platform?: SettingsSyncPlatformBucket | null
  ignoredKeys?: ReadonlySet<string>
}): SettingsSyncPayload {
  const { globalRules, platformRules, uiRules } = getAllowlistSchemas()
  const ignored = args.ignoredKeys
  const settingsOut: Record<string, unknown> = {}

  const sanitizedCustomThemes =
    args.categories.terminal && !ignored?.has('settings.terminalCustomThemes')
      ? sanitizeCustomThemes(args.settings.terminalCustomThemes)
      : []
  const customThemeIds = new Set(sanitizedCustomThemes.map((t) => t.id))

  for (const [key, rule] of Object.entries(globalRules)) {
    if (!args.categories[rule.category] || ignored?.has(`settings.${key}`)) {
      continue
    }
    if (key === 'terminalCustomThemes') {
      settingsOut.terminalCustomThemes = sanitizedCustomThemes
      continue
    }
    const rawValue = readOwnField(args.settings, key)
    if (rawValue === undefined || isLocallyPinnedGlobalValue(key, rawValue)) {
      continue
    }
    if (key === 'notifications') {
      const projected = projectNotifications(rawValue)
      if (projected) {
        settingsOut.notifications = projected
      }
      continue
    }
    if (key === 'voice') {
      const projected = projectVoice(rawValue)
      if (projected) {
        settingsOut.voice = projected
      }
      continue
    }
    if (key === 'sourceControlAi') {
      const projected = projectSourceControlAi(rawValue)
      if (projected) {
        settingsOut.sourceControlAi = projected
      }
      continue
    }
    if (key === 'commitMessageAi') {
      const projected = projectCommitMessageAi(rawValue)
      if (projected) {
        settingsOut.commitMessageAi = projected
      }
      continue
    }
    if (key === 'nativeChatAppearance') {
      const projected = projectNativeChatAppearance(rawValue)
      if (projected) {
        settingsOut.nativeChatAppearance = projected
      }
      continue
    }
    if (key === 'nativeChatProviders') {
      const projected = projectNativeChatProviders(rawValue)
      if (projected) {
        settingsOut.nativeChatProviders = projected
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

  const platformBucket = args.platform ?? toPlatformBucket(process.platform)
  const platformOut: Record<string, unknown> = {}
  if (platformBucket) {
    for (const [key, rule] of Object.entries(platformRules)) {
      if (
        !args.categories[rule.category] ||
        isSyncKeyIgnored(ignored, 'platformSettings', key, { platform: platformBucket })
      ) {
        continue
      }
      const rawValue = readOwnField(args.settings, key)
      if (rawValue === undefined) {
        continue
      }
      const parsed = rule.schema.safeParse(rawValue)
      if (parsed.success) {
        platformOut[key] = parsed.data
      }
    }
  }

  const uiOut: Record<string, unknown> = {}
  if (args.ui) {
    for (const [key, rule] of Object.entries(uiRules)) {
      if (!args.categories[rule.category] || isSyncKeyIgnored(ignored, 'ui', key)) {
        continue
      }
      const rawValue = readOwnField(args.ui, key)
      if (rawValue === undefined) {
        continue
      }
      if (key === 'statusBarUsageFormat') {
        const projected = projectStatusBarUsageFormat(rawValue)
        if (projected) {
          uiOut.statusBarUsageFormat = projected
        }
        continue
      }
      const parsed = rule.schema.safeParse(rawValue)
      if (parsed.success) {
        uiOut[key] = parsed.data
      }
    }
  }

  let keybindingsOut =
    args.categories.keybindings && !ignored?.has('keybindings')
      ? sanitizeKeybindingsPayload(args.keybindings)
      : undefined
  if (keybindingsOut && ignored && ignored.size > 0) {
    const filteredKb: SettingsSyncKeybindingsPayload = {}
    for (const bucket of SETTINGS_SYNC_KEYBINDING_BUCKETS) {
      if (ignored.has(`keybindings.${bucket}`)) {
        continue
      }
      const entries = keybindingsOut[bucket]
      if (!entries) {
        continue
      }
      const kept: Record<string, string[]> = {}
      for (const [actionId, chords] of Object.entries(entries)) {
        if (!isKeybindingActionIgnored(ignored, bucket, actionId) && Array.isArray(chords)) {
          kept[actionId] = chords
        }
      }
      if (Object.keys(kept).length > 0) {
        filteredKb[bucket] = kept
      }
    }
    keybindingsOut = Object.keys(filteredKb).length > 0 ? filteredKb : undefined
  }

  return {
    settings: settingsOut,
    ...(Object.keys(uiOut).length > 0 ? { ui: uiOut } : {}),
    ...(platformBucket && Object.keys(platformOut).length > 0
      ? { platformSettings: { [platformBucket]: platformOut } }
      : {}),
    ...(keybindingsOut ? { keybindings: keybindingsOut } : {})
  }
}

export function categoryForSyncKey(qualifiedKey: string): SettingsSyncCategory | null {
  if (qualifiedKey === 'keybindings' || qualifiedKey.startsWith('keybindings.')) {
    return 'keybindings'
  }
  const { globalRules, platformRules, uiRules } = getAllowlistSchemas()
  if (qualifiedKey.startsWith('settings.')) {
    const root = qualifiedKey.slice('settings.'.length).split('.')[0] ?? ''
    if (!Object.hasOwn(globalRules, root)) {
      return null
    }
    return globalRules[root]!.category
  }
  if (qualifiedKey.startsWith('platformSettings.')) {
    const parts = qualifiedKey.slice('platformSettings.'.length).split('.')
    const root = parts.length >= 2 ? (parts[1] ?? '') : (parts[0] ?? '')
    if (!Object.hasOwn(platformRules, root)) {
      return null
    }
    return platformRules[root]!.category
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
