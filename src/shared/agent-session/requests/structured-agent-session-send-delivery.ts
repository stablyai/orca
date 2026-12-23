import type { StructuredAgentSessionTargetSelection } from './structured-agent-session-send-mutation'

/** A message picked for another agent than the chat runs. */
export function structuredAgentSessionSendSwitchesAgent(
  targetAgent: string | undefined,
  currentAgent: string | undefined
): boolean {
  return targetAgent !== undefined && currentAgent !== undefined && targetAgent !== currentAgent
}

/** The one rule: a message for another agent never joins the running agent's turn. */
export function structuredAgentSessionSendDelivery(input: {
  requested: 'queue-if-active' | 'interrupt' | undefined
  targetAgent: string | undefined
  currentAgent: string | undefined
}): 'queue' | 'steer' | 'interrupt' {
  if (
    input.requested === 'queue-if-active' ||
    structuredAgentSessionSendSwitchesAgent(input.targetAgent, input.currentAgent)
  ) {
    return 'queue'
  }
  return input.requested === 'interrupt' ? 'interrupt' : 'steer'
}

/** What a client puts on the wire: its intent and the pick, never a decision about the pick. */
export function structuredAgentSessionSendWire(input: {
  requested: 'queue-if-active' | 'interrupt' | undefined
  queueSupported: boolean
  targetSelection: StructuredAgentSessionTargetSelection | undefined
  currentAgent: string
}): {
  delivery?: 'queue-if-active' | 'interrupt'
  targetSelection?: StructuredAgentSessionTargetSelection
} {
  const resolved = structuredAgentSessionSendDelivery({
    requested: input.requested,
    targetAgent: input.targetSelection?.agent,
    currentAgent: input.currentAgent
  })
  return {
    ...(resolved === 'queue' && input.queueSupported
      ? { delivery: 'queue-if-active' as const }
      : resolved === 'interrupt'
        ? { delivery: 'interrupt' as const }
        : {}),
    ...(input.targetSelection ? { targetSelection: input.targetSelection } : {})
  }
}
