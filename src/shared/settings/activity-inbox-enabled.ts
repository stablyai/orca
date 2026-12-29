import type { GlobalSettings } from './global-settings-types'

export function isActivityInboxEnabled(
  settings:
    | Partial<Pick<GlobalSettings, 'experimentalAppRail' | 'experimentalActivityCenter'>>
    | null
    | undefined
): boolean {
  return settings?.experimentalAppRail === true && settings.experimentalActivityCenter === true
}
