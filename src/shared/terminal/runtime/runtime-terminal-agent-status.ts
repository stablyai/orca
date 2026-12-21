import type { ChatAgentWatchdogState } from '../../native-chat/agent-presence/chat-agent-watchdog-policy'

export type RuntimeTerminalAgentStatusState = 'working' | 'permission' | 'idle' | null

export type RuntimeTerminalAgentStatus = {
  handle: string
  isRunningAgent: boolean
  status: RuntimeTerminalAgentStatusState
  /** A chat pane's watchdog verdict; older hosts and non-chat panes omit it. */
  chatAgent?: ChatAgentWatchdogState
  /** The pane's agent is stopped (Ctrl+Z), not gone; older hosts omit it. */
  suspended?: true
}
