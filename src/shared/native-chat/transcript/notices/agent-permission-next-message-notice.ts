// The note a chat shows when a permission pick couldn't apply to the running reply and waits for
// the next message (e.g. picking Full access on a Claude process launched without bypass).

import {
  isAgentChatPermissionMode,
  type AgentChatPermissionChoice
} from '../../../agent-launch/permissions/agent-chat-permission-mode'
import { agentPermissionSettingsSourceName } from '../../../agent-launch/permissions/agent-permission-settings-source'
import { agentChatPermissionModeCopy } from '../../../agent-session/options/permissions/structured-agent-session-permission-option'
import type { NativeChatTextBlock } from '../../native-chat-types'

export const AGENT_PERMISSION_NEXT_MESSAGE_FRAME_KIND = 'notice:permission-next-message'
export const AGENT_PERMISSION_NEXT_MESSAGE_COPY =
  '{{mode}} applies from your next message. Stop this reply to apply it now.'
export const AGENT_PERMISSION_OWN_NEXT_MESSAGE_COPY =
  '{{agent}} settings apply from your next message. Stop this reply to apply them now.'

const MAX_AGENT_NAME_CHARS = 64

export type AgentPermissionNextMessageNotice = {
  mode: AgentChatPermissionChoice
  agent: string
}

function readAgent(value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim() : ''
  return text && text.length <= MAX_AGENT_NAME_CHARS ? text : null
}

function readMode(value: unknown): AgentChatPermissionChoice | null {
  return value === 'own' || isAgentChatPermissionMode(value) ? value : null
}

export function readAgentPermissionNextMessageFrame(
  frame: NativeChatTextBlock['providerFrame']
): AgentPermissionNextMessageNotice | null {
  if (frame?.provider !== 'orca' || frame.kind !== AGENT_PERMISSION_NEXT_MESSAGE_FRAME_KIND) {
    return null
  }
  if (frame.payload.truncated) {
    return null
  }
  try {
    const value: unknown = JSON.parse(frame.payload.head)
    if (typeof value !== 'object' || value === null) {
      return null
    }
    const mode = readMode('mode' in value ? value.mode : null)
    const agent = readAgent('agent' in value ? value.agent : null)
    return mode && agent ? { mode, agent } : null
  } catch {
    return null
  }
}

/** The sentence clients that predate the notice print. */
export function agentPermissionNextMessageText(notice: AgentPermissionNextMessageNotice): string {
  const { mode, agent } = notice
  return mode === 'own'
    ? AGENT_PERMISSION_OWN_NEXT_MESSAGE_COPY.replace('{{agent}}', () =>
        agentPermissionSettingsSourceName(agent)
      )
    : AGENT_PERMISSION_NEXT_MESSAGE_COPY.replace(
        '{{mode}}',
        () => agentChatPermissionModeCopy(agent, mode).label
      )
}
