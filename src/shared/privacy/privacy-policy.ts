import type { GlobalSettings } from '../settings/global-settings-types'

export type PrivacyPolicySettings = Pick<GlobalSettings, 'privacyModeEnabled'> | null | undefined

export function isPrivacyModeEnabled(settings: PrivacyPolicySettings): boolean {
  return settings?.privacyModeEnabled === true
}

export function allowBackgroundTelemetry(settings: PrivacyPolicySettings): boolean {
  return !isPrivacyModeEnabled(settings)
}

export function allowBackgroundUpdatesAndRules(settings: PrivacyPolicySettings): boolean {
  return !isPrivacyModeEnabled(settings)
}

export function allowBackgroundProviderProbes(settings: PrivacyPolicySettings): boolean {
  return !isPrivacyModeEnabled(settings)
}

export function allowAutomaticTrackerReads(settings: PrivacyPolicySettings): boolean {
  return !isPrivacyModeEnabled(settings)
}

export function allowBackgroundAiHelpers(settings: PrivacyPolicySettings): boolean {
  return !isPrivacyModeEnabled(settings)
}

export function isRemoteMediaUrl(url: string | null | undefined): boolean {
  if (!url) {
    return false
  }
  try {
    let start = 0
    while (url.charCodeAt(start) <= 0x20) {
      start++
    }
    const normalized = url.slice(start).replace(/[\t\r\n]/g, '')
    if (/^[/\\]{2}/.test(normalized)) {
      return true
    }
    const protocol = new URL(normalized, 'local://base/').protocol
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

export function allowPassiveRemoteMedia(settings: PrivacyPolicySettings): boolean {
  return !isPrivacyModeEnabled(settings)
}
