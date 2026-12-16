import {
  queuedMessageCardSteers,
  type QueuedMessageCard
} from './structured-agent-session-queued-cards'

export type QueuedMessageSendNowAction = 'steer' | 'interrupt' | 'send' | 'resume'

/** Steer, interrupt (no mid-turn messages, or a pick for another agent), send, or resume (an
 *  automation run, released to run in its place in the queue after the running turn). */
export function queuedMessageCardSendNowAction(
  card: Pick<
    QueuedMessageCard,
    'hold' | 'command' | 'targetsOtherAgent' | 'interruptsTurn' | 'automationRun'
  >,
  agentWorking: boolean,
  steerInterrupts: boolean
): QueuedMessageSendNowAction {
  // Commands never reach a running turn; held cards still do, since Send overrides their hold.
  if (!agentWorking || card.command) {
    return 'send'
  }
  // An automation run never joins or ends the turn; a returned one is resent once the turn ends.
  if (card.automationRun) {
    return card.hold === 'returned' ? 'send' : 'resume'
  }
  if (steerInterrupts || card.targetsOtherAgent || card.interruptsTurn) {
    return 'interrupt'
  }
  return queuedMessageCardSteers(card) ? 'steer' : 'send'
}
