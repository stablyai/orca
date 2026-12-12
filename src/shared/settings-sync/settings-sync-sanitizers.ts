import type { GlobalSettings } from '../settings/global-settings-types'
import {
  normalizeTerminalCustomThemes,
  parseCustomTerminalThemeSelection,
  type TerminalCustomTheme
} from '../terminal-themes/terminal-custom-themes'
import { isKeybindingActionId } from '../keybindings/definitions'
import type {
  SettingsSyncKeybindingBucket,
  SettingsSyncKeybindingsPayload
} from './settings-sync-types'
import {
  AI_TEXT_OPERATION_SET,
  BUILTIN_NOTIFICATION_SOUND_SET,
  BUILTIN_TERMINAL_THEME_IDS,
  getAllowlistSchemas,
  ISO_TIMESTAMP_RE,
  isPlainObject,
  MAX_CUSTOM_THEMES,
  MAX_KEYBINDINGS_PER_BUCKET,
  PORTABLE_NOTIFICATION_KEYS,
  PORTABLE_VOICE_KEYS,
  PROTOTYPE_KEYS
} from './settings-sync-schemas'

function normalizeBindingValue(raw: unknown): string[] | null {
  if (raw === null) {
    return []
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    return trimmed.length > 0 && trimmed.length <= 120 ? [trimmed] : []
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

function sanitizeKeybindingBucket(raw: unknown): SettingsSyncKeybindingBucket | undefined {
  if (!isPlainObject(raw)) {
    return undefined
  }
  const out: SettingsSyncKeybindingBucket = {}
  let count = 0
  for (const [actionId, value] of Object.entries(raw)) {
    if (PROTOTYPE_KEYS.has(actionId) || !isKeybindingActionId(actionId)) {
      continue
    }
    if (count >= MAX_KEYBINDINGS_PER_BUCKET) {
      break
    }
    const normalized = normalizeBindingValue(value)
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
  raw: unknown
): SettingsSyncKeybindingsPayload | undefined {
  if (!isPlainObject(raw)) {
    return undefined
  }
  const common = sanitizeKeybindingBucket(raw.common)
  const mac = sanitizeKeybindingBucket(raw.mac)
  const windows = sanitizeKeybindingBucket(raw.windows)
  const linux = sanitizeKeybindingBucket(raw.linux)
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

export function projectNotifications(
  raw: GlobalSettings['notifications'] | undefined
): Record<string, unknown> | undefined {
  if (!isPlainObject(raw)) {
    return undefined
  }
  const candidate: Record<string, unknown> = {}
  for (const key of PORTABLE_NOTIFICATION_KEYS) {
    if (key === 'customSoundId') {
      const sound = raw.customSoundId
      if (typeof sound === 'string' && BUILTIN_NOTIFICATION_SOUND_SET.has(sound)) {
        candidate.customSoundId = sound
      }
      continue
    }
    if (raw[key] !== undefined) {
      candidate[key] = raw[key]
    }
  }
  const parsed = getAllowlistSchemas().notificationsPortableSchema.safeParse(candidate)
  return parsed.success ? parsed.data : undefined
}

export function projectVoice(
  raw: GlobalSettings['voice'] | undefined
): Record<string, unknown> | undefined {
  if (!isPlainObject(raw)) {
    return undefined
  }
  const candidate: Record<string, unknown> = {}
  for (const key of PORTABLE_VOICE_KEYS) {
    const value = raw[key]
    if (value !== undefined) {
      candidate[key] = value
    }
  }
  const parsed = getAllowlistSchemas().voicePortableSchema.safeParse(candidate)
  return parsed.success ? parsed.data : undefined
}

export function projectSourceControlAi(
  raw: GlobalSettings['sourceControlAi'] | undefined
): Record<string, unknown> | undefined {
  if (!isPlainObject(raw)) {
    return undefined
  }
  const candidate: Record<string, unknown> = {}
  if (raw.enabled !== undefined) {
    candidate.enabled = raw.enabled
  }
  if (isPlainObject(raw.instructionsByOperation)) {
    const filtered: Record<string, string> = {}
    for (const [op, text] of Object.entries(raw.instructionsByOperation)) {
      if (AI_TEXT_OPERATION_SET.has(op) && typeof text === 'string' && text.length <= 2_000) {
        filtered[op] = text
      }
    }
    candidate.instructionsByOperation = filtered
  }
  if (isPlainObject(raw.prCreationDefaults)) {
    candidate.prCreationDefaults = raw.prCreationDefaults
  }
  const parsed = getAllowlistSchemas().sourceControlAiPortableSchema.safeParse(candidate)
  return parsed.success && Object.keys(parsed.data).length > 0 ? parsed.data : undefined
}

export function projectCommitMessageAi(
  raw: GlobalSettings['commitMessageAi'] | undefined
): Record<string, unknown> | undefined {
  if (!isPlainObject(raw)) {
    return undefined
  }
  const prompt = typeof raw.customPrompt === 'string' ? raw.customPrompt : ''
  const parsed = getAllowlistSchemas().commitMessageAiPortableSchema.safeParse({
    customPrompt: prompt
  })
  return parsed.success ? parsed.data : undefined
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
