import {
  queuedMessageCardSteers,
  type QueuedMessageCard
} from './structured-agent-session-queued-cards'

export type QueuedMessageSendNowAction = 'steer' | 'interrupt' | 'send'

/** Steer a running turn, interrupt it where the agent takes no mid-turn message, or send.
 *  Returns null when a cross-agent card must wait for the running agent to finish. */
export function queuedMessageCardSendNowAction(
  card: Pick<QueuedMessageCard, 'hold' | 'command' | 'switchesTo' | 'targetsOtherAgent'>,
  agentWorking: boolean,
  steerInterrupts: boolean
): QueuedMessageSendNowAction | null {
  // Commands never reach a running turn; held cards still do, since Send overrides their hold.
  if (!agentWorking || card.command) {
    return 'send'
  }
  if (card.switchesTo || card.targetsOtherAgent) {
    return null
  }
  if (steerInterrupts) {
    return 'interrupt'
  }
  return queuedMessageCardSteers(card) ? 'steer' : 'send'
}
