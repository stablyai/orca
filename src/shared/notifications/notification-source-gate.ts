import type { AgentStatusState } from '../agent-status/contracts/agent-status-types'
import { isAgentNeedsInputAlert } from './mobile-push-alert'
import { hookAsk } from './notification-burst-cooldown'
import type { HostNotificationSettings, NotificationSettings } from './notification-settings-types'

type SourceGateSettings = HostNotificationSettings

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
  if (source === 'user-attention') {
    return settings.userAttention !== false
  }
  if (source !== 'agent-task-complete') {
    return true
  }
  return isAgentNeedsInputAlert(source, agentState)
    ? settings.agentNeedsInput
    : settings.agentTaskComplete
}

/** Push gateways and phones drop a source they do not know, so an ask for the person travels as an agent's needs-input alert. */
export function mobileNotificationKind<Source extends string>(
  source: Source | 'user-attention',
  agentState: AgentStatusState | undefined
): { source: Source | 'agent-task-complete'; agentState?: AgentStatusState; [hookAsk]?: true } {
  return source === 'user-attention'
    ? { source: 'agent-task-complete', agentState: 'waiting', [hookAsk]: true }
    : { source, ...(agentState ? { agentState } : {}) }
}

export function alertsOnViewedPrompts(
  settings: Pick<NotificationSettings, 'suppressWhenFocused'> | undefined
): boolean {
  return settings?.suppressWhenFocused === false
}
