import type { GlobalSettings } from './global-settings-types'

export const APPEARANCE_MENU_KEYS = [
  'showTasksButton',
  'showAutomationsButton',
  'showMobileButton',
  'showTitlebarAppName'
] as const satisfies readonly (keyof GlobalSettings)[]

export type AppearanceSetting = (typeof APPEARANCE_MENU_KEYS)[number]

export function isAppearanceSettingVisible(
  settings: GlobalSettings,
  key: AppearanceSetting
): boolean {
  return key === 'showMobileButton' ? settings[key] === true : settings[key] !== false
}
