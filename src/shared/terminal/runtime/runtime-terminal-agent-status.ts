import type { ChatAgentWatchdogState } from '../../native-chat/agent-presence/chat-agent-watchdog-policy'

export type RuntimeTerminalAgentStatusState = 'working' | 'permission' | 'idle' | null

export type RuntimeTerminalAgentStatus = {
  handle: string
  isRunningAgent: boolean
  status: RuntimeTerminalAgentStatusState
  /** A chat pane's watchdog verdict; older hosts and non-chat panes omit it. */
  chatAgent?: ChatAgentWatchdogState
}
