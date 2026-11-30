import { agentMessageSenderName } from '../../agent-session/journal/agent-session-message-source'
import { parseOrcaSessionAddress } from '../../agent-session/identity/orca-session-address'

const SHOWN_SESSION_ID_LENGTH = 8

/** What a sender's mail address calls it when nothing else names it: a script's `--from qa-gate`
 *  reads "qa-gate", a Dispatch or run its id, a chat its short session id. */
export function senderAddressName(address: string): string | null {
  const sessionId = parseOrcaSessionAddress(address)
  const name = sessionId
    ? sessionId.slice(0, SHOWN_SESSION_ID_LENGTH)
    : address.replace(/^(dispatch|run):/, '')
  return agentMessageSenderName(name)
}
