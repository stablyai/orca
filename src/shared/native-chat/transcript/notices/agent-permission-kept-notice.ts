// The note a chat shows when its agent refuses a permission mode write for the session and keeps
// the mode it enforces (for example a Hermes session whose source is not ACP).

import {
  isAgentChatPermissionMode,
  type AgentChatPermissionMode
} from '../../../agent-launch/permissions/agent-chat-permission-mode'
import { agentChatPermissionModeCopy } from '../../../agent-session/options/permissions/structured-agent-session-permission-option'
import type { NativeChatTextBlock } from '../../native-chat-types'

export const AGENT_PERMISSION_KEPT_FRAME_KIND = 'notice:permission-kept'
export const AGENT_PERMISSION_KEPT_COPY =
  '{{agent}} did not accept {{mode}} for this session, so it stays in {{running}}.'

const MAX_AGENT_NAME_CHARS = 64

export type AgentPermissionKeptNotice = {
  mode: AgentChatPermissionMode
  running: AgentChatPermissionMode
  agent: string
}

function readAgent(value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim() : ''
  return text && text.length <= MAX_AGENT_NAME_CHARS ? text : null
}

function readMode(value: unknown): AgentChatPermissionMode | null {
  return isAgentChatPermissionMode(value) ? value : null
}

export function readAgentPermissionKeptFrame(
  frame: NativeChatTextBlock['providerFrame']
): AgentPermissionKeptNotice | null {
  if (frame?.provider !== 'orca' || frame.kind !== AGENT_PERMISSION_KEPT_FRAME_KIND) {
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
    const running = readMode('running' in value ? value.running : null)
    const agent = readAgent('agent' in value ? value.agent : null)
    return mode && running && agent ? { mode, running, agent } : null
  } catch {
    return null
  }
}

/** The sentence clients that predate the notice print. */
export function agentPermissionKeptText(notice: AgentPermissionKeptNotice): string {
  const { mode, running, agent } = notice
  return AGENT_PERMISSION_KEPT_COPY.replace('{{agent}}', () => agent)
    .replace('{{mode}}', () => agentChatPermissionModeCopy(agent, mode).label)
    .replace('{{running}}', () => agentChatPermissionModeCopy(agent, running).label)
}
