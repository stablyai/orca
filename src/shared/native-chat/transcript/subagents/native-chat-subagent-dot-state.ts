import type { AgentDotState } from '../../../agent-dot-state'
import type { NativeChatSubagentState } from '../../native-chat-types'

const DOT_STATE: Record<NativeChatSubagentState, AgentDotState> = {
  working: 'working',
  idle: 'idle',
  completed: 'done',
  failed: 'failed',
  stopped: 'interrupted',
  unverifiable: 'unverifiable'
}

/** The agents strip's dot for a subagent state, so a subagent reads the same on every surface. */
export function nativeChatSubagentDotState(state: NativeChatSubagentState): AgentDotState {
  return DOT_STATE[state]
}
