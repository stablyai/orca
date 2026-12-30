import type { NativeChatMessage } from '../../native-chat-types'

export type NativeChatTurnBoundary = Readonly<{
  turnKey: string
  kind: 'user' | 'automation' | 'agent-mail' | 'task' | 'cross-bot' | 'system' | 'agent'
  sourceKnown: boolean
  name: string | null
  sessionId: string | null
  trigger: 'scheduled' | 'event' | 'manual' | null
  startedAt: number | null
}>

function openerBoundary(
  message: NativeChatMessage | undefined,
  turnKey: string,
  startedAt: number | null
): NativeChatTurnBoundary {
  const base = { turnKey, name: null, sessionId: null, trigger: null, startedAt }
  const run = message?.automationRun ?? message?.automationRunNotStarted?.run
  if (run) {
    return {
      ...base,
      kind: 'automation',
      sourceKnown: true,
      name: run.automation.name,
      trigger: run.trigger
    }
  }
  if (message?.from) {
    const { senders, orchestration } = message.from
    return {
      ...base,
      kind:
        orchestration?.message === 'mail-notice'
          ? 'agent-mail'
          : orchestration?.message === 'task'
            ? 'task'
            : 'cross-bot',
      sourceKnown: true,
      name:
        senders
          .map((sender) => sender.name)
          .filter(Boolean)
          .join(', ') || null,
      sessionId: senders.length === 1 ? senders[0]!.party.orcaSessionId : null
    }
  }
  if (message?.orcaNotice || message?.restartContinuation) {
    return { ...base, kind: 'system', sourceKnown: true }
  }
  if (message?.role === 'user') {
    return { ...base, kind: 'user', sourceKnown: true }
  }
  return { ...base, kind: 'agent', sourceKnown: false }
}

// Only the journal opener can identify a turn. A later steer can have a different sender.
export function nativeChatTurnBoundaries(
  messages: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  turnStatuses: {
    active?: { startedAt: number | null } | null
    completedByTurn: Readonly<Record<string, { startedAt: number | null }>>
  },
  liveTurnKey?: string
): Map<string, NativeChatTurnBoundary> {
  const boundaries = new Map<string, NativeChatTurnBoundary>()
  turnKeys.forEach((turnKey, index) => {
    if (turnKey === undefined) {
      return
    }
    const message = messages[index]
    const opener = message?.id === turnKey ? message : undefined
    if (!opener && boundaries.has(turnKey)) {
      return
    }
    const startedAt =
      turnStatuses.completedByTurn[turnKey]?.startedAt ??
      (liveTurnKey === turnKey ? turnStatuses.active?.startedAt : null) ??
      opener?.timestamp ??
      null
    boundaries.set(turnKey, openerBoundary(opener, turnKey, startedAt))
  })
  return boundaries
}
