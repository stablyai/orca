import type { GlobalSettings } from './global-settings-types'

export const DEFAULT_LINK_OPENING_SETTINGS = {
  openLinksInApp: false,
  localhostWorktreeLabelsEnabled: false,
  openLinksInAppPreferencePrompted: false,
  openLinksInAppModifierInverts: false,
  openLinksInAppInBackground: false,
  openLinksInAppPlacement: 'split',
  openLinksInExistingBrowserTab: false,
  terminalLinkActionPopoverEnabled: true,
  terminalLinkClickBehavior: 'actions',
  terminalUrlMiddleClickBehavior: 'open'
} satisfies Partial<GlobalSettings>
