import type { AgentJournalRenderItem } from '../../journal/agent-session-journal-types'
import { sliceAtCodeUnitLimit } from '../../../text/surrogate-safe-text-slice'
import { approvalRecordTool } from './agent-session-approval-tool'
import { readShellApprovalDetail } from './agent-session-approval-shell-detail'

/** What a chat agent waits on a person to approve, as `worktree ps` and `bot chats` list it. */
export type AgentPendingApproval = {
  tool: string
  /** One line: a shell call's command alone, else the prompt's description, detail or title. */
  summary: string
  /** Host clock (ms) when the prompt was recorded. */
  requestedAt: number
}

const SUMMARY_CHARS = 240

/** The oldest approval among a chat's actionable prompts; null when none waits. */
export function agentPendingApproval(
  prompts: readonly AgentJournalRenderItem[] | undefined
): AgentPendingApproval | null {
  // Prompts arrive in sequence order; the oldest is the earliest recorded, ties keep that order.
  const item = prompts
    ?.filter(({ body }) => body.kind === 'approval' && body.resolution.state === 'pending')
    .reduce<AgentJournalRenderItem | undefined>(
      (oldest, next) => (oldest && oldest.observedAt <= next.observedAt ? oldest : next),
      undefined
    )
  if (!item || item.body.kind !== 'approval') {
    return null
  }
  const { toolName, title, description, detail } = item.body
  const command = detail ? readShellApprovalDetail(detail, toolName, description)?.command : null
  const text = (command || description || detail || title).replace(/\s+/g, ' ').trim()
  return {
    tool: approvalRecordTool(toolName, title),
    summary:
      text.length > SUMMARY_CHARS ? `${sliceAtCodeUnitLimit(text, SUMMARY_CHARS - 1)}…` : text,
    requestedAt: item.observedAt
  }
}
