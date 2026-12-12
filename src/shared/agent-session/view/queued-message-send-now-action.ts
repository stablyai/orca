import {
  queuedMessageCardSteers,
  type QueuedMessageCard
} from './structured-agent-session-queued-cards'

export type QueuedMessageSendNowAction = 'steer' | 'interrupt' | 'send'

/** Steer a running turn, interrupt it where the agent takes no mid-turn message or the card is
 *  for another agent, or send. */
export function queuedMessageCardSendNowAction(
  card: Pick<QueuedMessageCard, 'hold' | 'command' | 'targetsOtherAgent'>,
  agentWorking: boolean,
  steerInterrupts: boolean
): QueuedMessageSendNowAction {
  // Commands never reach a running turn; held cards still do, since Send overrides their hold.
  if (!agentWorking || card.command) {
    return 'send'
  }
  if (steerInterrupts || card.targetsOtherAgent) {
    return 'interrupt'
  }
  return queuedMessageCardSteers(card) ? 'steer' : 'send'
}
