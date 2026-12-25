import { parseAgentSessionInteractionCommand } from '../../../agent-session/options/permissions/agent-session-interaction-mode'
import type { AgentType } from '../../../agent-status/contracts/agent-status-types'
import type { AgentSessionSlashCommand } from '../../../agent-session/agent-session-wire'
import {
  prepareStructuredAgentSessionComposerCommand,
  isStructuredAgentSessionGoalCommand
} from '../../../agent-session/view/structured-agent-session-composer'

/** Provider prompt commands remain content; host actions cannot replace a queued body. */
export function queuedMessageEditAcceptsText(
  text: string,
  agent: AgentType,
  reported: readonly AgentSessionSlashCommand[] | undefined,
  hostSetsGoals: boolean,
  hostSetsInteractionMode: boolean,
  opensMcpPanel = false,
  startsNewHomeChat = false
): boolean {
  return prepareQueuedMessageEditText(
    agent,
    reported,
    hostSetsGoals,
    hostSetsInteractionMode,
    opensMcpPanel,
    startsNewHomeChat
  )(text)
}

export function prepareQueuedMessageEditText(
  agent: AgentType,
  reported: readonly AgentSessionSlashCommand[] | undefined,
  hostSetsGoals: boolean,
  hostSetsInteractionMode: boolean,
  opensMcpPanel = false,
  startsNewHomeChat = false
): (text: string) => boolean {
  const hostCommand = prepareStructuredAgentSessionComposerCommand(agent, reported)
  return (text) =>
    !(
      hostCommand(text) ||
      (hostSetsInteractionMode && parseAgentSessionInteractionCommand(agent, text) !== null) ||
      (hostSetsGoals && isStructuredAgentSessionGoalCommand(text)) ||
      /^\/resume(?:\s|$)/i.test(text) ||
      (opensMcpPanel && /^\/mcp(?:\s|$)/i.test(text)) ||
      (startsNewHomeChat && /^\s*\/new-chat(?:\s|$)/i.test(text))
    )
}
