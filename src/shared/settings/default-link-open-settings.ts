import type { GlobalSettings } from './global-settings-types'

export function buildDefaultLinkOpenSettings(): Pick<
  GlobalSettings,
  | 'openLinksInApp'
  | 'localhostWorktreeLabelsEnabled'
  | 'openLinksInAppPreferencePrompted'
  | 'openLinksInAppModifierInverts'
  | 'openLinksInAppInBackground'
  | 'openLinksInAppPlacement'
  | 'terminalLinkActionPopoverEnabled'
  | 'terminalLinkClickBehavior'
  | 'terminalUrlMiddleClickBehavior'
  | 'browserExtensionsEnabled'
> {
  return {
    openLinksInApp: false,
    localhostWorktreeLabelsEnabled: false,
    openLinksInAppPreferencePrompted: false,
    openLinksInAppModifierInverts: false,
    openLinksInAppInBackground: false,
    openLinksInAppPlacement: 'split',
    terminalLinkActionPopoverEnabled: true,
    terminalLinkClickBehavior: 'actions',
    terminalUrlMiddleClickBehavior: 'open',
    browserExtensionsEnabled: true
  }
}
