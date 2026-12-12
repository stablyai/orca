import type { GlobalSettings } from '../settings/global-settings-types'
import {
  SETTINGS_SYNC_KEYBINDING_BUCKETS,
  type SettingsSyncClearsPayload,
  type SettingsSyncKeybindingsPayload
} from './settings-sync-types'
import {
  isKeybindingActionIgnored,
  isPlainObject,
  PORTABLE_NATIVE_CHAT_APPEARANCE_KEYS,
  PORTABLE_NOTIFICATION_KEYS,
  PORTABLE_VOICE_KEYS
} from './settings-sync-schemas'
import {
  isLocallyPinnedNotificationSound,
  projectCommitMessageAi,
  projectNativeChatAppearance,
  projectNativeChatProviders,
  projectNotifications,
  projectSourceControlAi,
  projectVoice,
  sanitizeKeybindingsPayload,
  stableEqual
} from './settings-sync-sanitizers'

const PORTABLE_SOURCE_CONTROL_AI_KEYS = [
  'enabled',
  'instructionsByOperation',
  'prCreationDefaults'
] as const

const PORTABLE_COMMIT_MESSAGE_AI_KEYS = ['customPrompt'] as const

function stripPortableKeys(
  current: unknown,
  portableKeys: readonly string[]
): Record<string, unknown> {
  if (!isPlainObject(current)) {
    return {}
  }
  const portable = new Set<string>(portableKeys)
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(current)) {
    if (!portable.has(k) && v !== undefined) {
      out[k] = v
    }
  }
  return out
}

export function applyCompositeGlobalSetting(args: {
  key: string
  value: unknown
  currentSettings: GlobalSettings
  settingsPatch: Record<string, unknown>
  appliedKeys: string[]
  skippedKeys: string[]
}): boolean {
  const { key, value, currentSettings, settingsPatch, appliedKeys, skippedKeys } = args
  const qKey = `settings.${key}`
  if (key === 'notifications') {
    const projected = projectNotifications(value, { rejectForbiddenKeys: true })
    if (!projected) {
      skippedKeys.push(qKey)
      return true
    }
    const next = {
      ...stripPortableKeys(currentSettings.notifications, PORTABLE_NOTIFICATION_KEYS),
      ...projected
    }
    if (isLocallyPinnedNotificationSound(currentSettings.notifications)) {
      next.customSoundId = 'custom'
    }
    if (!stableEqual(next, currentSettings.notifications)) {
      settingsPatch.notifications = next
      appliedKeys.push(qKey)
    }
    return true
  }
  if (key === 'voice') {
    const projected = projectVoice(value, { rejectForbiddenKeys: true })
    if (!projected) {
      skippedKeys.push(qKey)
      return true
    }
    const next: Record<string, unknown> = {
      ...stripPortableKeys(currentSettings.voice, PORTABLE_VOICE_KEYS),
      ...projected
    }
    if (!stableEqual(next, currentSettings.voice)) {
      settingsPatch.voice = next
      appliedKeys.push(qKey)
    }
    return true
  }
  if (key === 'sourceControlAi') {
    const projected = projectSourceControlAi(value, { rejectForbiddenKeys: true })
    if (!projected) {
      skippedKeys.push(qKey)
      return true
    }
    const next: Record<string, unknown> = {
      ...stripPortableKeys(currentSettings.sourceControlAi, PORTABLE_SOURCE_CONTROL_AI_KEYS),
      ...projected
    }
    if (!stableEqual(next, currentSettings.sourceControlAi)) {
      settingsPatch.sourceControlAi = next
      appliedKeys.push(qKey)
    }
    return true
  }
  if (key === 'commitMessageAi') {
    const projected = projectCommitMessageAi(value)
    if (!projected) {
      skippedKeys.push(qKey)
      return true
    }
    const next = {
      ...stripPortableKeys(currentSettings.commitMessageAi, PORTABLE_COMMIT_MESSAGE_AI_KEYS),
      ...projected
    }
    if (!stableEqual(next, currentSettings.commitMessageAi)) {
      settingsPatch.commitMessageAi = next
      appliedKeys.push(qKey)
    }
    return true
  }
  if (key === 'nativeChatAppearance') {
    const projected = projectNativeChatAppearance(value)
    if (!projected) {
      skippedKeys.push(qKey)
      return true
    }
    const next = {
      ...stripPortableKeys(
        currentSettings.nativeChatAppearance,
        PORTABLE_NATIVE_CHAT_APPEARANCE_KEYS
      ),
      ...projected
    }
    if (!stableEqual(next, currentSettings.nativeChatAppearance)) {
      settingsPatch.nativeChatAppearance = next
      appliedKeys.push(qKey)
    }
    return true
  }
  if (key === 'nativeChatProviders') {
    const projected = projectNativeChatProviders(value)
    if (!projected) {
      skippedKeys.push(qKey)
      return true
    }
    if (!stableEqual(projected, currentSettings.nativeChatProviders)) {
      settingsPatch.nativeChatProviders = projected
      appliedKeys.push(qKey)
    }
    return true
  }
  return false
}

export function mergeKeybindingPatch(args: {
  remoteKb: SettingsSyncKeybindingsPayload | undefined
  currentKb: SettingsSyncKeybindingsPayload | undefined
  kbClears: SettingsSyncClearsPayload['keybindings']
  ignoredKeys?: ReadonlySet<string>
  replaceAll: boolean
}): SettingsSyncKeybindingsPayload | null {
  const sanitizedCurrent = sanitizeKeybindingsPayload(args.currentKb) ?? {}
  const sanitizedRemote = sanitizeKeybindingsPayload(args.remoteKb) ?? {}
  const merged: SettingsSyncKeybindingsPayload = {}
  for (const bucket of SETTINGS_SYNC_KEYBINDING_BUCKETS) {
    const clearSet = new Set(args.kbClears?.[bucket] ?? [])
    const nextBucket: Record<string, string[]> = {}
    const curBucket = sanitizedCurrent[bucket] ?? {}
    for (const [actionId, chords] of Object.entries(curBucket)) {
      if (!Array.isArray(chords)) {
        continue
      }
      const actionIgnored = isKeybindingActionIgnored(args.ignoredKeys, bucket, actionId)
      if (actionIgnored || (!args.replaceAll && !clearSet.has(actionId))) {
        nextBucket[actionId] = chords
      }
    }
    const remBucket = sanitizedRemote[bucket] ?? {}
    for (const [actionId, chords] of Object.entries(remBucket)) {
      if (Array.isArray(chords) && !isKeybindingActionIgnored(args.ignoredKeys, bucket, actionId)) {
        nextBucket[actionId] = chords
      }
    }
    if (Object.keys(nextBucket).length > 0) {
      merged[bucket] = nextBucket
    }
  }
  return stableEqual(merged, sanitizedCurrent) ? null : merged
}
