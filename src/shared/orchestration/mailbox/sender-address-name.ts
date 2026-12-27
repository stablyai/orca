import { agentMessageSenderName } from '../../agent-session/journal/agent-session-message-source'
import { parseOrcaSessionAddress } from '../../agent-session/identity/orca-session-address'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../agent-session/identity/orca-session-address-prefix'
import { isTerminalHandle } from '../../terminal/terminal-handle-prefix'

const SHOWN_SESSION_ID_LENGTH = 8
const ORCA_ADDRESS = new RegExp(`^(dispatch:|run:|${ORCA_SESSION_ADDRESS_PREFIX})`)
/** What a send with no `--from` is recorded as; it names no one. */
export const UNNAMED_SENDER = 'unknown'
/** A paired computer's mail is labelled `<address> on <computer>`; an address has no spaces. */
const PAIRED_SUFFIX = ' on '

/** A paired label's own address and its ` on <computer>`; a local name is all address. */
export function pairedLabelParts(address: string): { own: string; suffix: string } {
  const at = address.indexOf(PAIRED_SUFFIX)
  return at > 0
    ? { own: address.slice(0, at), suffix: address.slice(at) }
    : { own: address, suffix: '' }
}

/** Shell-safe, and never a UUID (any case or version), a handle or id Orca makes, or a copied tab id. */
const PROGRAM_NAME =
  /^(?!(?:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|unknown)$)(?!term_|structworker_|run_|ctx_|task_|msg_|structured-agent-session-|bot-group-)[a-z0-9][a-z0-9._-]{0,63}$/i

/** Whether `--from` is a plain name a program outside Orca may give itself and read its answers by. */
export function isProgramName(address: string): boolean {
  return PROGRAM_NAME.test(address)
}

/** What a sender's mail address calls it when nothing else names it: a script's `--from qa-gate`
 *  reads "qa-gate", a Dispatch or run its id, a chat its short session id. */
export function senderAddressName(address: string): string | null {
  if (address === UNNAMED_SENDER) {
    return null
  }
  const { own, suffix } = pairedLabelParts(address)
  const sessionId = parseOrcaSessionAddress(own)
  const name = sessionId
    ? sessionId.slice(0, SHOWN_SESSION_ID_LENGTH)
    : own.replace(ORCA_ADDRESS, '')
  return agentMessageSenderName(`${name}${suffix}`)
}

/** The name a sender gave itself with `--from` (a script, a CLI tool); null for an address Orca
 *  gave one of its own agents, whose id names no one to a reader. */
export function selfNamedSenderName(address: string): string | null {
  const { own } = pairedLabelParts(address)
  return ORCA_ADDRESS.test(own) || isTerminalHandle(own) ? null : senderAddressName(address)
}
