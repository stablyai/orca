import type {
  AgentMessageSender,
  AgentMessageSource,
  OrchestrationMailMessage
} from '../../journal/agent-session-message-source'

/** The sender a notice's message came from. A stored index counts only while it still names a sender
 *  at the message's own address; older mail has none and takes the first sender there. */
export function createMailSenderLookup(senders: AgentMessageSource['senders']) {
  let firstByAddress: Map<string, AgentMessageSender> | undefined
  let next = 0
  return ({
    from,
    senderIndex
  }: Pick<OrchestrationMailMessage, 'from' | 'senderIndex'>): AgentMessageSender | undefined => {
    const indexed = senderIndex === undefined ? undefined : senders[senderIndex]
    if (indexed?.party.address === from) {
      return indexed
    }
    firstByAddress ??= new Map()
    const cached = firstByAddress.get(from)
    if (cached) {
      return cached
    }
    // Only legacy or stale indexes need a search. Scan each sender at most once per card.
    while (next < senders.length) {
      const sender = senders[next++]!
      const address = sender.party.address
      if (!firstByAddress.has(address)) {
        firstByAddress.set(address, sender)
      }
      if (address === from) {
        return sender
      }
    }
    return undefined
  }
}

function senderIdentity({ party, name, agent, bot, host }: AgentMessageSender) {
  return [party.address, party.terminalHandle, party.orcaSessionId, name, agent, bot, host] as const
}

export function sameMailSender(a: AgentMessageSender, b: AgentMessageSender): boolean {
  if (a === b) {
    return true
  }
  const left = senderIdentity(a)
  const right = senderIdentity(b)
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) {
      return false
    }
  }
  return true
}

/** Equal for senders a card draws alike, so a reused terminal that kept its name stays one sender. */
export function mailSenderKey(sender: AgentMessageSender): string {
  return JSON.stringify(senderIdentity(sender))
}
