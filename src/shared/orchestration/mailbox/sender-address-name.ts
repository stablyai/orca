import { agentMessageSenderName } from '../../agent-session/journal/agent-session-message-source'
import { parseOrcaSessionAddress } from '../../agent-session/identity/orca-session-address'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../agent-session/identity/orca-session-address-prefix'
import { isTerminalHandle } from '../../terminal/terminal-handle-prefix'

const SHOWN_SESSION_ID_LENGTH = 8
const ORCA_ADDRESS = new RegExp(`^(dispatch:|run:|${ORCA_SESSION_ADDRESS_PREFIX})`)

/** What a sender's mail address calls it when nothing else names it: a script's `--from qa-gate`
 *  reads "qa-gate", a Dispatch or run its id, a chat its short session id. */
export function senderAddressName(address: string): string | null {
  const sessionId = parseOrcaSessionAddress(address)
  return agentMessageSenderName(
    sessionId ? sessionId.slice(0, SHOWN_SESSION_ID_LENGTH) : address.replace(ORCA_ADDRESS, '')
  )
}

/** The name a sender gave itself with `--from` (a script, a CLI tool); null for an address Orca
 *  gave one of its own agents, whose id names no one to a reader. */
export function selfNamedSenderName(address: string): string | null {
  return ORCA_ADDRESS.test(address) || isTerminalHandle(address) ? null : senderAddressName(address)
}
