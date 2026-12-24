import type {
  AgentMessageSender,
  AgentMessageSource,
  OrchestrationMailMessage
} from '../../journal/agent-session-message-source'

/** The sender a notice's message came from. A stored index counts only while it still names a sender
 *  at the message's own address; older mail has none and takes the first sender there. */
export function mailMessageSender(
  senders: AgentMessageSource['senders'],
  { from, senderIndex }: Pick<OrchestrationMailMessage, 'from' | 'senderIndex'>
): AgentMessageSender | undefined {
  const indexed = senderIndex === undefined ? undefined : senders[senderIndex]
  return indexed?.party.address === from
    ? indexed
    : senders.find((sender) => sender.party.address === from)
}

/** Equal for senders a card draws alike, so a reused terminal that kept its name stays one sender. */
export function mailSenderKey({ party, name, agent, bot, host }: AgentMessageSender): string {
  return JSON.stringify([
    party.address,
    party.terminalHandle,
    party.orcaSessionId,
    name,
    agent,
    bot,
    host
  ])
}
