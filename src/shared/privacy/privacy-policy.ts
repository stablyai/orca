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
  return Boolean(url && /^(?:https?:)?\/\//i.test(url.trim()))
}

export function allowPassiveRemoteMedia(settings: PrivacyPolicySettings): boolean {
  return !isPrivacyModeEnabled(settings)
}
