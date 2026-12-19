import { isAgentNeedsInputAlert } from './mobile-push-alert'
import type { HostNotificationSettings, NotificationSettings } from './notification-settings-types'

type SourceGateSettings = HostNotificationSettings

/** The desktop's per-source preferences; paired phones receive an alert only when this allows it. */
export function isNotificationSourceEnabled(
  settings: SourceGateSettings,
  source: string,
  agentState: string | undefined,
  isBotSession = false
): boolean {
  if (!settings.enabled) {
    return false
  }
  if (source === 'terminal-bell') {
    return settings.terminalBell
  }
  if (source !== 'agent-task-complete') {
    return true
  }
  if (isAgentNeedsInputAlert(source, agentState)) {
    return isBotSession ? settings.botNeedsInput : settings.agentNeedsInput
  }
  return isBotSession ? settings.botTaskComplete : settings.agentTaskComplete
}

export function alertsOnViewedPrompts(
  settings: Pick<NotificationSettings, 'suppressWhenFocused'> | undefined
): boolean {
  return settings?.suppressWhenFocused === false
}
