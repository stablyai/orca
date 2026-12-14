import type { GlobalSettings } from '../settings/global-settings-types'
import { normalizeDictationTerms } from '../speech/dictation/dictation-dictionary'
import { normalizeNativeChatProviderChoices } from '../native-chat/settings/native-chat-providers'
import { normalizeStatusBarUsageFormat } from '../status-bar/status-bar-usage-format'
import {
  AI_TEXT_OPERATION_SET,
  BUILTIN_NOTIFICATION_SOUND_SET,
  getAllowlistSchemas,
  isPlainObject,
  PORTABLE_NATIVE_CHAT_APPEARANCE_KEYS,
  PORTABLE_NOTIFICATION_KEYS,
  PORTABLE_VOICE_KEYS
} from './settings-sync-schemas'
import { isForbiddenSyncKey } from './settings-sync-canonical'

function hasForbiddenChildKey(rec: Record<string, unknown>): boolean {
  return Object.keys(rec).some((k) => isForbiddenSyncKey(k))
}

export function isLocallyPinnedNotificationSound(
  notifications: GlobalSettings['notifications'] | undefined
): boolean {
  return notifications?.customSoundId === 'custom'
}

export function projectNotifications(
  raw: unknown,
  options: { rejectForbiddenKeys?: boolean } = {}
): Record<string, unknown> | undefined {
  if (!isPlainObject(raw)) {
    return undefined
  }
  if (options.rejectForbiddenKeys && hasForbiddenChildKey(raw)) {
    return undefined
  }
  const shape = getAllowlistSchemas().notificationsPortableSchema.shape
  const out: Record<string, unknown> = {}
  for (const key of PORTABLE_NOTIFICATION_KEYS) {
    const val = raw[key]
    if (val === undefined) {
      continue
    }
    if (key === 'customSoundId') {
      if (typeof val === 'string' && BUILTIN_NOTIFICATION_SOUND_SET.has(val)) {
        out.customSoundId = val
      }
      continue
    }
    const parsed = shape[key].safeParse(val)
    if (parsed.success && parsed.data !== undefined) {
      out[key] = parsed.data
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function projectVoice(
  raw: unknown,
  options: { rejectForbiddenKeys?: boolean } = {}
): Record<string, unknown> | undefined {
  if (!isPlainObject(raw)) {
    return undefined
  }
  if (options.rejectForbiddenKeys && hasForbiddenChildKey(raw)) {
    return undefined
  }
  const shape = getAllowlistSchemas().voicePortableSchema.shape
  const out: Record<string, unknown> = {}
  for (const key of PORTABLE_VOICE_KEYS) {
    const val = raw[key]
    if (val === undefined) {
      continue
    }
    if (key === 'dictationTerms') {
      const normalized = normalizeDictationTerms(val)
      if (normalized) {
        out.dictationTerms = normalized
      }
      continue
    }
    const parsed = shape[key].safeParse(val)
    if (parsed.success && parsed.data !== undefined) {
      out[key] = parsed.data
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function projectSourceControlAi(
  raw: unknown,
  options: { rejectForbiddenKeys?: boolean } = {}
): Record<string, unknown> | undefined {
  if (!isPlainObject(raw)) {
    return undefined
  }
  if (options.rejectForbiddenKeys && hasForbiddenChildKey(raw)) {
    return undefined
  }
  const shape = getAllowlistSchemas().sourceControlAiPortableSchema.shape
  const out: Record<string, unknown> = {}
  if (typeof raw.enabled === 'boolean') {
    out.enabled = raw.enabled
  }
  if (isPlainObject(raw.instructionsByOperation)) {
    const filtered: Record<string, string> = {}
    for (const [op, text] of Object.entries(raw.instructionsByOperation)) {
      if (AI_TEXT_OPERATION_SET.has(op) && typeof text === 'string' && text.length <= 2_000) {
        filtered[op] = text
      }
    }
    if (Object.keys(filtered).length > 0) {
      out.instructionsByOperation = filtered
    }
  }
  if (isPlainObject(raw.prCreationDefaults)) {
    const parsed = shape.prCreationDefaults.safeParse(raw.prCreationDefaults)
    if (parsed.success && parsed.data && Object.keys(parsed.data).length > 0) {
      out.prCreationDefaults = parsed.data
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function projectCommitMessageAi(raw: unknown): Record<string, unknown> | undefined {
  if (!isPlainObject(raw)) {
    return undefined
  }
  if (typeof raw.customPrompt !== 'string' || raw.customPrompt.length > 2_000) {
    return undefined
  }
  return { customPrompt: raw.customPrompt }
}

export function projectNativeChatAppearance(raw: unknown): Record<string, unknown> | undefined {
  if (!isPlainObject(raw)) {
    return undefined
  }
  const shape = getAllowlistSchemas().nativeChatAppearancePortableSchema.shape
  const out: Record<string, unknown> = {}
  for (const key of PORTABLE_NATIVE_CHAT_APPEARANCE_KEYS) {
    const val = raw[key]
    if (val === undefined) {
      continue
    }
    const parsed = shape[key].safeParse(val)
    if (parsed.success && parsed.data !== undefined) {
      out[key] = parsed.data
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function projectNativeChatProviders(raw: unknown): Record<string, boolean> | undefined {
  if (!isPlainObject(raw)) {
    return undefined
  }
  const normalized = normalizeNativeChatProviderChoices(raw)
  const out: Record<string, boolean> = {}
  for (const [k, v] of Object.entries(normalized)) {
    if (typeof v === 'boolean') {
      out[k] = v
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function projectStatusBarUsageFormat(raw: unknown): Record<string, unknown> | undefined {
  if (!isPlainObject(raw)) {
    return undefined
  }
  const normalized = normalizeStatusBarUsageFormat(raw)
  const parsed = getAllowlistSchemas().statusBarUsageFormatSchema.safeParse(normalized)
  return parsed.success ? parsed.data : undefined
}
