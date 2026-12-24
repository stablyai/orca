import type { NotificationSettings } from './notification-settings-types'
import { DEFAULT_LONG_RUNNING_COMMAND_SECONDS } from './long-running-command'

export function getDefaultNotificationSettings(): NotificationSettings {
  return {
    enabled: true,
    agentTaskComplete: true,
    agentNeedsInput: true,
    terminalBell: false,
    longRunningCommand: false,
    longRunningCommandSeconds: DEFAULT_LONG_RUNNING_COMMAND_SECONDS,
    suppressWhenFocused: true,
    customSoundId: 'system',
    customSoundPath: null,
    customSoundVolume: 100,
    mutedNotificationSourceIds: [],
    notifyHiddenWorkspaces: false,
    dockUnreadBadge: false
  }
}
