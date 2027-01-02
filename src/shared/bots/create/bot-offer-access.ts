// What a bot's offer card asks for its new bot: a permission mode and a project.
import type { AgentChatPermissionMode } from '../../agent-launch/permissions/agent-chat-permission-mode'
import {
  savableChatPermissionModes,
  savedChatPermissionMode
} from '../../agent-launch/permissions/agent-chat-permission-support'
import { agentChatPermissionModeCopy } from '../../agent-session/options/permissions/structured-agent-session-permission-option'

/** The mode saved for a bot made on `agent`: Ask where it lacks the card's, none where it never asks. */
export function offeredPermissionOn(
  agent: string,
  mode: AgentChatPermissionMode
): AgentChatPermissionMode | undefined {
  const support = savableChatPermissionModes(agent)
  return support ? savedChatPermissionMode(support, mode) : undefined
}

/** What that bot can do, for the owner to see before creating it. */
export function shownOfferPermission(
  agent: string,
  mode: AgentChatPermissionMode
): AgentChatPermissionMode {
  return offeredPermissionOn(agent, mode) ?? 'full-access'
}

/** Edit moved to an `agent` the owner didn't choose and `mode` would change: they pick one. */
export function offerAgentUnpicked(
  agent: string,
  chosen: string | undefined,
  mode?: AgentChatPermissionMode | 'inherit'
): boolean {
  const kept = mode && mode !== 'inherit' && shownOfferPermission(agent, mode) === mode
  return Boolean(mode && agent !== chosen && !kept)
}

export function botOfferAccessText(proposal: {
  agent?: string
  permissionMode?: AgentChatPermissionMode
  project?: { name: string }
}): string {
  const { agent, permissionMode: mode, project } = proposal
  const permission = mode && `Permission: ${agentChatPermissionModeCopy(agent ?? '', mode).label}.`
  return [permission, project && `Project: ${project.name}.`].filter(Boolean).join(' ')
}
