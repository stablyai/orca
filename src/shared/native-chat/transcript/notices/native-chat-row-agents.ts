import type { NativeChatMessage } from '../../native-chat-types'
import type { StructuredAgentId } from '../../../agent-session/lifecycle/provider-handles/agent-session-provider-handle'

/** The agent each row ran under, for rows before the chat's latest switch; a row the map omits ran
 *  under the chat's current agent. Read from the switch dividers, newest first, so a notice such as
 *  "Grok isn't signed in" keeps naming Grok after the chat switches back. */
export function nativeChatRowAgents(
  messages: readonly NativeChatMessage[]
): ReadonlyMap<string, StructuredAgentId> {
  const agents = new Map<string, StructuredAgentId>()
  let agent: StructuredAgentId | undefined
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!
    const divider = message.blocks.find(
      (block) => block.type === 'text' && block.harnessSwitch !== undefined
    )
    if (divider?.type === 'text' && divider.harnessSwitch) {
      agent = divider.harnessSwitch.fromAgent
    } else if (agent) {
      agents.set(message.id, agent)
    }
  }
  return agents
}
