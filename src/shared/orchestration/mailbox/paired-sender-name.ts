import { agentMessageSenderName } from '../../agent-session/journal/agent-session-message-source'
import { pairedLabelParts, selfNamedSenderName } from './sender-address-name'

/** Who sent mail from a computer paired with this one, either side of the pairing. `computer` is
 *  this computer's name for a server it pulls from, or a client's Orca's name for itself; '' when
 *  none was named. `botName` is the sender's bot as its own Orca named it. */
export type PairedSender = {
  computer: string
  botName: string | null
  /** Its Orca left no card where it asked (`send --on` writes none), so no answer shows on one. */
  noCard?: true
}

/** A saved bot request's paired sender, from any shape Orca has written: `fromPairedComputer`, or
 *  the older `fromPairedServer` (a server's agent, never named by bot) and `fromComputer` (null when
 *  unnamed). An empty or null computer is still paired, just unnamed; null when not paired. */
export function savedPairedSender(record: {
  fromBotName?: string | null
  fromPairedComputer?: string
  fromPairedServer?: string
  fromComputer?: string | null
}): PairedSender | null {
  if (typeof record.fromPairedComputer === 'string') {
    return { computer: record.fromPairedComputer, botName: record.fromBotName ?? null }
  }
  if (typeof record.fromPairedServer === 'string') {
    return { computer: record.fromPairedServer, botName: null }
  }
  if (record.fromComputer !== undefined) {
    return { computer: record.fromComputer ?? '', botName: record.fromBotName ?? null }
  }
  return null
}

/** That computer's bot by name on it, else the name its sender gave itself (`from`, the mail's
 *  address: "qa-gate on Build Box"), else an agent there. Never "your owner's": a paired computer
 *  may be someone else's. */
export function pairedSenderName(sender: PairedSender, from: string): string {
  const computer = sender.computer || 'another computer'
  const name = sender.botName || selfNamedSenderName(pairedLabelParts(from).own)
  return name ? `${name} on ${computer}` : `an agent on ${computer}`
}

/** The computer a paired Orca's mail label names. Every Orca labels its mail `<address> on <computer>`,
 *  and an address has no spaces, so an Orca from before it sent a sender still says where it is from. */
export function pairedLabelComputer(label: string): string | null {
  const at = label.indexOf(' on ')
  if (at <= 0 || label.slice(0, at).includes(' ')) {
    return null
  }
  return agentMessageSenderName(label.slice(at + ' on '.length))
}
