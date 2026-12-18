import type { AgentMainAgentVerdictSource } from '../../agent-status/lifecycle/agent-main-agent-verdict'
import { hookRowAgentPhase } from '../../agent-status/lifecycle/agent-transitions'
import { parseAskFromStatus } from '../../native-chat/input/native-chat-ask'

export type PluginPromptKindRow = AgentMainAgentVerdictSource & {
  interactivePrompt?: string
  toolName?: string
}

/** Coarse kind only: question text, options and tool input never reach plugins. */
export function readPluginPromptKind(row: PluginPromptKindRow): 'question' | undefined {
  if (hookRowAgentPhase(row) !== 'needs-you') {
    return undefined
  }
  return parseAskFromStatus(row.interactivePrompt, row.toolName) ? 'question' : undefined
}
