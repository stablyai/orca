import { isAgentNeedsInputAlert } from './mobile-push-alert'
import type { HostNotificationSettings, NotificationSettings } from './notification-settings-types'

// Phones never get long-running-command alerts, so host settings omit its switch.
type SourceGateSettings = HostNotificationSettings &
  Partial<Pick<NotificationSettings, 'longRunningCommand'>>

/** The desktop's per-source preferences; paired phones receive an alert only when this allows it. */
export function isNotificationSourceEnabled(
  settings: SourceGateSettings,
  source: string,
  agentState: string | undefined
): boolean {
  if (!settings.enabled) {
    return false
  }
  if (source === 'terminal-bell') {
    return settings.terminalBell
  }
  if (source === 'long-running-command') {
    return settings.longRunningCommand === true
  }
  if (source !== 'agent-task-complete') {
    return true
  }
  return isAgentNeedsInputAlert(source, agentState)
    ? settings.agentNeedsInput
    : settings.agentTaskComplete
}

export function alertsOnViewedPrompts(
  settings: Pick<NotificationSettings, 'suppressWhenFocused'> | undefined
): boolean {
  return settings?.suppressWhenFocused === false
}
