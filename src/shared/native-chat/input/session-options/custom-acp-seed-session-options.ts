import {
  isCustomAcpAgentId,
  normalizeCustomAcpAgents
} from '../../../agent-launch/custom-acp/custom-acp-agent'
import type { AgentType } from '../../../agent-status/contracts/agent-status-types'
import type { GlobalSettings } from '../../../settings/global-settings-types'
import type { PersistedNativeChatSessionOptions } from '../native-chat-session-options'

/** The saved session options with a custom agent's default model in place of its last chat pick,
 *  keeping the options remembered for that model; null when `agent` has no default model. */
export function withCustomAcpDefaultModel(
  settings: Partial<Pick<GlobalSettings, 'customAcpAgents' | 'nativeChatSessionOptions'>>,
  agent: AgentType
): PersistedNativeChatSessionOptions | null {
  const model = isCustomAcpAgentId(agent)
    ? normalizeCustomAcpAgents(settings.customAcpAgents).find(({ id }) => id === agent)
        ?.defaultModel
    : undefined
  if (!model) {
    return null
  }
  const persisted = settings.nativeChatSessionOptions
  return { ...persisted, [agent]: { ...persisted?.[agent], model } }
}
