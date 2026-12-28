import type { GlobalSettings } from './global-settings-types'
import { getDefaultVoiceSettings } from '../orca-profiles/constants'
import { getDefaultNotificationSettings } from '../notifications/notification-settings-defaults'
import { buildDefaultSettings } from './default-global-settings'

// Use buildDefaultSettings so adding a setting does not require duplicating it in every test fixture.
export function createGlobalSettingsFixture(
  overrides: Partial<GlobalSettings> = {}
): GlobalSettings {
  return {
    ...buildDefaultSettings({
      // Callers supply the real directory; no platform-specific default belongs here.
      workspaceDir: overrides.workspaceDir ?? '',
      appFontFamily: 'Geist',
      editorAutoSaveDelayMs: 1000,
      primarySelectionMiddleClickPaste: false,
      primarySelectionDefaultedForLinux: false,
      terminalFontFamily: 'JetBrains Mono',
      terminalFontWeight: 500,
      terminalInactivePaneOpacity: 0.5,
      terminalRightClickToPaste: false,
      notifications: getDefaultNotificationSettings(),
      voice: getDefaultVoiceSettings()
    }),
    ...overrides
  }
}
