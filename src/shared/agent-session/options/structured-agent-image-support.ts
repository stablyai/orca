import type { AgentSessionRegisteredAgent } from '../agent-discovery/agent-session-registered-agents'
import { isAgentSessionHandleProvider } from '../lifecycle/provider-handles/agent-session-provider-handle'

/** Whether a chat may carry images: what its session's options report said, else what its host
 *  registered for the agent, else what every build has always sent the agents it ships. An unlisted
 *  agent claims nothing. */
export function structuredAgentAcceptsImages(
  record: AgentSessionRegisteredAgent | undefined,
  agent: string,
  reported?: boolean
): boolean {
  return (
    reported ?? (record ? record.capabilities.imagePrompts : isAgentSessionHandleProvider(agent))
  )
}
