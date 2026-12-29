import { unrefTimer } from '../../timers/unref-timer'
import { MOBILE_RELAY_CLOSE_CODE } from '../relay/mobile-relay-close-codes'
import type {
  AuthenticatedRuntimeChannelOpener,
  ChannelClose
} from './remote-runtime-authenticated-channel'
import type { ChannelClosed, LinkMember } from './shared-host-link-group'

// Another share's link is up, so a share's own dial (only to keep its credential) is not worth a long wait.
const OWN_CREDENTIAL_DIAL_MS = 10_000

/**
 * Dials a share's own link only for Relay to install or renew its credential. `done` hears once: with
 * the close when Relay or the host refused this very share, else null, credential kept or not. The
 * answer ends the dial.
 */
export function dialToKeepCredential(
  member: LinkMember,
  own: AuthenticatedRuntimeChannelOpener,
  done: (refused: ChannelClosed | null) => void,
  onReleased: () => void
): () => void {
  let settled = false
  const settle = (refused: ChannelClosed | null): void => {
    if (!settled) {
      settled = true
      done(refused)
    }
  }
  member.dialingApart = true
  const opened = own({
    onTransportOpen: () => {},
    onAuthenticating: () => {},
    onAuthenticated: () => {},
    onText: () => {},
    onBinary: () => {},
    onAnswer: () => {},
    onCredentialKept: () => settle(null),
    onReleased,
    // A full or unreached host says nothing of this share.
    onClosed: (...closed) => settle(closed[2] && !isCredentialRefused(closed[2]) ? null : closed)
  })
  if (!opened.ok) {
    member.dialingApart = false
    onReleased()
    // Still waiting out a refusal of its own: the others' link carries it meanwhile.
    const waiting = opened.error.closeCode === MOBILE_RELAY_CLOSE_CODE.LIMIT_EXCEEDED
    settle(waiting ? null : [opened.error, 'protocol_error'])
    return () => {}
  }
  const timer = setTimeout(() => settle(null), OWN_CREDENTIAL_DIAL_MS)
  unrefTimer(timer)
  return () => {
    clearTimeout(timer)
    member.dialingApart = false
    opened.channel.close()
  }
}

/** Relay's hello said so. Without one, the same code only ends a connection that was slow to start. */
export function isCredentialRefused(close: ChannelClose): boolean {
  return (
    close.code === MOBILE_RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL &&
    close.rejectedByRelayHello === true
  )
}
