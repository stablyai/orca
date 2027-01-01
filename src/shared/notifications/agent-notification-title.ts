import { normalizeAgentSessionConversationName } from '../agent-session/conversation-naming/agent-session-conversation-name'
import { sliceAtCodeUnitLimit } from '../text/surrogate-safe-text-slice'
import type { AgentNotificationTitleFormat } from './notification-settings-types'

const CONTEXT_LIMIT = 80

function shorten(text: string, limit: number): string {
  return text.length <= limit ? text : `${sliceAtCodeUnitLimit(text, limit - 1)}…`
}

/** Desktop banners and the settings preview share the same space for names. */
export function agentNotificationTitle(
  format: AgentNotificationTitleFormat,
  workspace: string,
  session: string | undefined,
  status: string
): string {
  const name = normalizeAgentSessionConversationName(session)
  if (!name || format === 'workspace' || name === workspace) {
    return `${workspace} - ${status}`
  }
  if (format === 'session') {
    return `${shorten(name, CONTEXT_LIMIT)} - ${status}`
  }
  // A long project name must leave room for the part that distinguishes two sessions.
  const room = CONTEXT_LIMIT - ' - '.length
  const left = shorten(workspace, Math.max(Math.floor(room / 2), room - name.length))
  return `${left} - ${shorten(name, room - left.length)} - ${status}`
}
