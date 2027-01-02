import {
  queuedMessageCardSteers,
  type QueuedMessageCard
} from './structured-agent-session-queued-cards'

export type QueuedMessageSendNowAction = 'steer' | 'interrupt' | 'send'

/** Steer, interrupt (no mid-turn messages, or a pick for another agent), or send. */
export function queuedMessageCardSendNowAction(
  card: Pick<
    QueuedMessageCard,
    'hold' | 'command' | 'targetsOtherAgent' | 'interruptsTurn' | 'canRequeue' | 'automationRun'
  >,
  agentWorking: boolean,
  steerInterrupts: boolean
): QueuedMessageSendNowAction {
  // Commands never reach a running turn; held cards still do, since Send overrides their hold.
  if (
    !agentWorking ||
    card.command ||
    (card.canRequeue && (card.automationRun || card.targetsOtherAgent))
  ) {
    return 'send'
  }
  if (steerInterrupts || card.targetsOtherAgent || card.interruptsTurn) {
    return 'interrupt'
  }
  return queuedMessageCardSteers(card) ? 'steer' : 'send'
}
