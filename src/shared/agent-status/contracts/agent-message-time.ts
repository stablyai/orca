import { agentProviderSessionsCompatible } from '../../agent-session/lifecycle/resume/agent-provider-session-equality'
import { sameAgentStatusTerminalOwner } from '../identity/agent-status-terminal-owner'
import type { AgentStatusEntry } from './agent-status-types'

export function validMessageTime(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

/** Older hosts date conversation previews with their corresponding turn clocks. */
export function latestTurnMessageTime(
  preview: Pick<
    AgentStatusEntry,
    'prompt' | 'lastAssistantMessage' | 'lastAssistantMessageIsToolOutput'
  >,
  turnStartedAt: number | undefined,
  turnEndedAt: number | undefined
): number | undefined {
  const promptAt = preview.prompt.trim() ? validMessageTime(turnStartedAt) : undefined
  const replyAt =
    preview.lastAssistantMessage?.trim() && !preview.lastAssistantMessageIsToolOutput
      ? validMessageTime(turnEndedAt)
      : undefined
  return Math.max(promptAt ?? 0, replyAt ?? 0) || undefined
}

type MessageOwner = Pick<
  AgentStatusEntry,
  'agentType' | 'connectionId' | 'worktreeId' | 'providerSession' | 'orcaSessionId' | 'observation'
>

export function sameMessageOwner(previous: MessageOwner, next: MessageOwner): boolean {
  return (
    previous.agentType === next.agentType &&
    (!previous.observation ||
      !next.observation ||
      previous.observation.authorityId !== next.observation.authorityId ||
      previous.observation.incarnation === next.observation.incarnation) &&
    (!previous.orcaSessionId ||
      !next.orcaSessionId ||
      previous.orcaSessionId === next.orcaSessionId) &&
    (!previous.providerSession ||
      !next.providerSession ||
      agentProviderSessionsCompatible(
        next.agentType,
        previous.providerSession,
        next.providerSession
      )) &&
    sameAgentStatusTerminalOwner(
      { worktreeId: previous.worktreeId, connectionId: previous.connectionId ?? null },
      { worktreeId: next.worktreeId, connectionId: next.connectionId ?? null }
    )
  )
}

type MessageRow = MessageOwner &
  Pick<
    AgentStatusEntry,
    | 'prompt'
    | 'lastAssistantMessage'
    | 'lastAssistantMessageIsToolOutput'
    | 'turnStartedAt'
    | 'turnEndedAt'
    | 'latestMessageAt'
    | 'fallbackMessageAt'
  >

export function agentMessageTime(entry?: MessageRow): number | undefined {
  return (
    entry &&
    (validMessageTime(entry.latestMessageAt) ??
      validMessageTime(entry.fallbackMessageAt) ??
      latestTurnMessageTime(entry, entry.turnStartedAt, entry.turnEndedAt))
  )
}

export function resolveAgentMessageTiming(
  previous: MessageRow | undefined,
  next: MessageRow,
  incoming: number | null | undefined,
  reset = false
): Pick<AgentStatusEntry, 'latestMessageAt' | 'fallbackMessageAt'> {
  const retained =
    incoming !== null && !reset && previous && sameMessageOwner(previous, next)
      ? previous
      : undefined
  const latestMessageAt = validMessageTime(incoming) ?? validMessageTime(retained?.latestMessageAt)
  const fallbackMessageAt =
    latestMessageAt === undefined && incoming !== null
      ? Math.max(
          agentMessageTime(retained) ?? 0,
          latestTurnMessageTime(next, next.turnStartedAt, next.turnEndedAt) ?? 0
        ) || undefined
      : undefined
  return { latestMessageAt, fallbackMessageAt }
}
