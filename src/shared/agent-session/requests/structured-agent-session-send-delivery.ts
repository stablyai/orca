import type {
  StructuredAgentSessionSendControl,
  StructuredAgentSessionTargetSelection
} from './structured-agent-session-send-mutation'

/** A message picked for another agent than the chat runs. */
export function structuredAgentSessionSendSwitchesAgent(
  targetAgent: string | undefined,
  currentAgent: string | undefined
): boolean {
  return targetAgent !== undefined && currentAgent !== undefined && targetAgent !== currentAgent
}

/** The one rule: a message for another agent never joins the running agent's turn. */
export function structuredAgentSessionSendDelivery(input: {
  requested: 'queue-if-active' | undefined
  targetAgent: string | undefined
  currentAgent: string | undefined
}): 'queue' | 'steer' {
  return input.requested === 'queue-if-active' ||
    structuredAgentSessionSendSwitchesAgent(input.targetAgent, input.currentAgent)
    ? 'queue'
    : 'steer'
}

/** What a client puts on the wire: its intent and the pick, never a decision about the pick. */
export function structuredAgentSessionSendWire(input: {
  requested: 'queue-if-active' | undefined
  queueSupported: boolean
  /** The chat is working, so a queued message is drawn as a waiting card. */
  isWorking: boolean
  behindTurnSupported: boolean
  targetSelection: StructuredAgentSessionTargetSelection | undefined
  currentAgent: string
}): Pick<StructuredAgentSessionSendControl, 'delivery' | 'writtenBehindTurn' | 'targetSelection'> {
  const queues =
    input.queueSupported &&
    structuredAgentSessionSendDelivery({
      requested: input.requested,
      targetAgent: input.targetSelection?.agent,
      currentAgent: input.currentAgent
    }) === 'queue'
  return {
    ...(queues ? { delivery: 'queue-if-active' as const } : {}),
    ...(queues && input.isWorking && input.behindTurnSupported
      ? { writtenBehindTurn: true as const }
      : {}),
    ...(input.targetSelection ? { targetSelection: input.targetSelection } : {})
  }
}
