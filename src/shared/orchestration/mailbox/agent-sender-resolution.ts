import type { AgentMessageSender } from '../../agent-session/journal/agent-session-message-source'
import { parseOrcaSessionAddress } from '../../agent-session/identity/orca-session-address'
import { sameAgentIdentity } from '../../agent-status/title/agent-title-owner'
import type { AgentSenderAssociation } from './agent-sender-associations'

/** Where a card's sender runs on its host now, before the saved-kind check the card layer adds. */
export type AgentSenderResolution<TLocation> =
  | { kind: 'located'; location: TLocation }
  /** Two hosts or rows claim it: no live link, and never a guess between them. */
  | { kind: 'ambiguous' }
  /** The host runs nothing under the identities the card saved: a closed chat, a terminal that
   *  exited or was respawned, or a sender with no identity this host can name. */
  | { kind: 'gone'; sender: 'chat' | 'terminal' | 'other' }
  /** The host publishes nothing: an older Orca, read through its own lookup. */
  | { kind: 'legacy' }

const AMBIGUOUS: AgentSenderResolution<never> = Object.freeze({ kind: 'ambiguous' })
const LEGACY: AgentSenderResolution<never> = Object.freeze({ kind: 'legacy' })

/** The identities a card names its sender by, most specific first: the Dispatch a Started-worker
 *  card records, the chat session, the terminal handle it sent from, a federated Dispatch. */
export function agentSenderIdentities(
  sender: AgentMessageSender,
  dispatchId: string | undefined
): string[] {
  if (sender.host) {
    return []
  }
  const { address, orcaSessionId, terminalHandle } = sender.party
  const sessionId = orcaSessionId ?? parseOrcaSessionAddress(address)
  return [
    dispatchId ? `dispatch:${dispatchId}` : undefined,
    sessionId ? `orca_session_id:${sessionId}` : undefined,
    terminalHandle && !terminalHandle.startsWith('dispatch:') ? terminalHandle : undefined,
    address.startsWith('dispatch:') ? address : undefined
  ].filter((identity): identity is string => Boolean(identity))
}

/** A terminal may outlive its sender; only a saved actor reference selects current activity. */
export function agentMessageActivitySender(
  sender: AgentMessageSender | undefined,
  dispatchId?: string
): AgentMessageSender | undefined {
  if (!sender || sender.host) {
    return undefined
  }
  const session = sender.party.orcaSessionId ?? parseOrcaSessionAddress(sender.party.address)
  const address = session
    ? `orca_session_id:${session}`
    : dispatchId
      ? `dispatch:${dispatchId}`
      : sender.party.address.startsWith('dispatch:')
        ? sender.party.address
        : undefined
  return address
    ? { ...sender, party: { address, orcaSessionId: session, terminalHandle: null } }
    : undefined
}

/** Two known kinds that can't be one agent are evidence against the sender; equal, compatible
 *  or unknown kinds prove nothing, so they don't veto. */
export function isKnownDifferentAgentKind(
  saved: string | undefined,
  live: string | undefined
): boolean {
  return Boolean(saved && live && live !== 'unknown' && !sameAgentIdentity(saved, live))
}

/** Absent publication is old-host compatibility; the first identity the host proves selects
 *  the one target, and an ambiguous one never falls through to another. */
export function resolveAgentSenderAssociation<
  TLocation extends Pick<AgentSenderAssociation, 'dispatchActor'>
>(
  hasPublication: boolean,
  read: (identity: string) => TLocation | null | undefined,
  sender: AgentMessageSender,
  dispatchId?: string
): AgentSenderResolution<TLocation> {
  if (sender.host) {
    return { kind: 'gone', sender: 'other' }
  }
  const { address, orcaSessionId, terminalHandle } = sender.party
  const sessionId = orcaSessionId ?? parseOrcaSessionAddress(address)
  if (address.startsWith('run:') && !sessionId && !terminalHandle) {
    return { kind: 'gone', sender: 'other' }
  }
  if (!hasPublication) {
    return LEGACY
  }
  for (const identity of agentSenderIdentities(sender, dispatchId)) {
    const location = read(identity)
    if (location === null) {
      return AMBIGUOUS
    }
    if (location) {
      const role = address.startsWith('dispatch:') || dispatchId !== undefined
      const stableSession = identity.startsWith('orca_session_id:')
      if (
        (identity.startsWith('dispatch:') || (role && !stableSession)) &&
        location.dispatchActor !== true
      ) {
        continue
      }
      return { kind: 'located', location }
    }
  }
  return {
    kind: 'gone',
    sender: sessionId
      ? 'chat'
      : terminalHandle && !terminalHandle.startsWith('dispatch:')
        ? 'terminal'
        : 'other'
  }
}
