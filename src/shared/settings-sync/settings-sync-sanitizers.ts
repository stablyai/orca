import {
  normalizeTerminalCustomThemes,
  parseCustomTerminalThemeSelection,
  type TerminalCustomTheme
} from '../terminal-themes/terminal-custom-themes'
import { isPluginUiLanguage } from '../i18n/ui-language'
import { isKeybindingActionId } from '../keybindings/definitions'
import type {
  SettingsSyncKeybindingBucket,
  SettingsSyncKeybindingsPayload
} from './settings-sync-types'
import {
  BUILTIN_TERMINAL_THEME_IDS,
  ISO_TIMESTAMP_RE,
  isPlainObject,
  MAX_CUSTOM_THEMES,
  MAX_KEYBINDINGS_PER_BUCKET,
  PROTOTYPE_KEYS
} from './settings-sync-schemas'

export {
  isLocallyPinnedNotificationSound,
  projectCommitMessageAi,
  projectNativeChatAppearance,
  projectNativeChatProviders,
  projectNotifications,
  projectSourceControlAi,
  projectStatusBarUsageFormat,
  projectVoice
} from './settings-sync-composite-projections'

export function normalizeKeybindingValue(raw: unknown): string[] | null {
  if (raw === null) {
    return []
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed.length > 120) {
      return null
    }
    return trimmed.length > 0 ? [trimmed] : []
  }
  if (Array.isArray(raw) && raw.length <= 8) {
    const out: string[] = []
    for (const item of raw) {
      if (typeof item !== 'string') {
        return null
      }
      const trimmed = item.trim()
      if (trimmed.length > 120) {
        return null
      }
      if (trimmed.length > 0) {
        out.push(trimmed)
      }
    }
    return out
  }
  return null
}

function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      return true
    }
  }
  return false
}

function sanitizeKeybindingBucket(
  raw: unknown,
  allowUnknownActionIds: boolean
): SettingsSyncKeybindingBucket | undefined {
  if (!isPlainObject(raw)) {
    return undefined
  }
  const out: SettingsSyncKeybindingBucket = {}
  let count = 0
  for (const [actionId, value] of Object.entries(raw)) {
    if (
      PROTOTYPE_KEYS.has(actionId) ||
      actionId.length === 0 ||
      actionId.length > 400 ||
      hasControlChar(actionId)
    ) {
      continue
    }
    if (!allowUnknownActionIds && !isKeybindingActionId(actionId)) {
      continue
    }
    if (count >= MAX_KEYBINDINGS_PER_BUCKET) {
      break
    }
    const normalized = normalizeKeybindingValue(value)
    if (normalized !== null) {
      Object.defineProperty(out, actionId, {
        value: normalized,
        enumerable: true,
        writable: true,
        configurable: true
      })
      count += 1
    }
  }
  return count > 0 ? out : undefined
}

export function sanitizeKeybindingsPayload(
  raw: unknown,
  options: { allowUnknownActionIds?: boolean } = {}
): SettingsSyncKeybindingsPayload | undefined {
  if (!isPlainObject(raw)) {
    return undefined
  }
  const allowUnknown = options.allowUnknownActionIds === true
  const common = sanitizeKeybindingBucket(raw.common, allowUnknown)
  const mac = sanitizeKeybindingBucket(raw.mac, allowUnknown)
  const windows = sanitizeKeybindingBucket(raw.windows, allowUnknown)
  const linux = sanitizeKeybindingBucket(raw.linux, allowUnknown)
  if (!common && !mac && !windows && !linux) {
    return undefined
  }
  return {
    ...(common ? { common } : {}),
    ...(mac ? { mac } : {}),
    ...(windows ? { windows } : {}),
    ...(linux ? { linux } : {})
  }
}

export function sanitizeCustomThemes(raw: unknown): TerminalCustomTheme[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const normalized = normalizeTerminalCustomThemes(raw)
  const out: TerminalCustomTheme[] = []
  for (const theme of normalized) {
    if (out.length >= MAX_CUSTOM_THEMES) {
      break
    }
    if (theme.id.length < 1 || theme.id.length > 100) {
      continue
    }
    if (theme.name.length < 1 || theme.name.length > 120) {
      continue
    }
    const importedAt = ISO_TIMESTAMP_RE.test(theme.importedAt)
      ? theme.importedAt
      : '1970-01-01T00:00:00.000Z'
    const unsupportedFeatures = Array.isArray(theme.unsupportedFeatures)
      ? theme.unsupportedFeatures
          .filter((item): item is string => typeof item === 'string' && item.length <= 80)
          .slice(0, 20)
      : undefined
    const { sourceLabel: _dropped, ...rest } = theme
    out.push({
      ...rest,
      importedAt,
      ...(unsupportedFeatures && unsupportedFeatures.length > 0 ? { unsupportedFeatures } : {})
    })
  }
  return out
}

export function isLocallyPinnedGlobalValue(key: string, value: unknown): boolean {
  if (key === 'appIcon') {
    return value === 'custom'
  }
  if (key === 'uiLanguage') {
    return typeof value === 'string' && isPluginUiLanguage(value)
  }
  if (key === 'terminalThemeDark' || key === 'terminalThemeLight') {
    return typeof value === 'string' && value.startsWith('plugin:')
  }
  return false
}

export function isPortableTerminalThemeSelection(
  selection: unknown,
  customThemeIds: ReadonlySet<string>
): selection is string {
  if (typeof selection !== 'string' || selection.length === 0 || selection.length > 120) {
    return false
  }
  if (BUILTIN_TERMINAL_THEME_IDS.has(selection)) {
    return true
  }
  const customId = parseCustomTerminalThemeSelection(selection)
  return customId !== null && customThemeIds.has(customId)
}

function canonicalizeForEq(value: unknown, depth = 0): unknown {
  if (depth > 16 || value === null || typeof value !== 'object') {
    return value
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeForEq(item, depth + 1))
  }
  const out: Record<string, unknown> = {}
  const entries = Object.entries(value)
    .filter(([k, v]) => !PROTOTYPE_KEYS.has(k) && v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  for (const [k, v] of entries) {
    Object.defineProperty(out, k, {
      value: canonicalizeForEq(v, depth + 1),
      enumerable: true,
      writable: true,
      configurable: true
    })
  }
  return out
}

export function stableEqual(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false
  }
  return JSON.stringify(canonicalizeForEq(a)) === JSON.stringify(canonicalizeForEq(b))
}
