import {
  DELEGATED_MOBILE_DEVICE_SYNC_ORIGIN_RUNTIME_CAPABILITY,
  DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY,
  DELEGATED_RUNTIME_DEVICES_RUNTIME_CAPABILITY,
  DELEGATED_RUNTIME_DEVICES_SSH_RUNTIME_CAPABILITY
} from '../pairing/delegated-mobile-device-contract'
import { DELEGATED_PHONE_SERVER_OFFER_RUNTIME_CAPABILITY } from '../pairing/delegated-phone-server-offer-contract'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../sidebar-list/feed/sidebar-inputs-switch'

// Only the paired desktop can issue this prefix. Older relays pass upstream error data through.
export const RELAY_REQUEST_NOT_FORWARDED = 'relay_not_forwarded:'
export const MOBILE_RELAY_REDEEM_REFUSAL_CAPABILITY = 'mobile.relay-redeem-refusal.v1' as const

export function isRelayRedeemRefusal(
  data: unknown,
  target: string,
  capabilities?: readonly string[]
): boolean {
  return (
    target.startsWith('runtime:') &&
    data === RELAY_REQUEST_NOT_FORWARDED + target &&
    capabilities?.includes(MOBILE_RELAY_REDEEM_REFUSAL_CAPABILITY) === true
  )
}

// Send executionHost only after capability negotiation: older desktops ignore it and would execute locally.
export const MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY = 'mobile.desktop-relay.v1' as const

// Reject a redirected request before forwarding when the configured server's peer changed.
export const MOBILE_RELAY_PEER_BINDING_RUNTIME_CAPABILITY = 'mobile.relay-peer-binding.v1' as const

// The desktop answers server-row snapshots and row deltas, as worktree.ps does for its own rows.
export const MOBILE_RELAY_HOST_WORKTREE_DELTAS_RUNTIME_CAPABILITY =
  'mobile.relay-host-worktree-deltas.v1' as const

// Hosts that publish relayHostsChanged, so a phone polls mobileRelay.hosts.list only as a backstop.
export const MOBILE_RELAY_HOSTS_CHANGED_EVENT_RUNTIME_CAPABILITY =
  'mobile.relay-hosts-changed-event.v1' as const

// Hosts that publish relayHostRowsChanged while a phone that read a server's rows stays connected.
export const MOBILE_RELAY_HOST_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY =
  'mobile.relay-host-rows-changed-event.v1' as const

// Relayed snapshot reads of row-change servers come from the server's own row deltas, so a phone may read them per notice.
export const MOBILE_RELAY_HOST_ROWS_SERVER_DELTA_RUNTIME_CAPABILITY =
  'mobile.relay-host-rows-server-delta.v1' as const

// A server whose rows no longer fit one reply answers tooLarge, unread until its epoch changes or a phone
// sends retryTooLarge; a phone may read such a desktop's paired servers per notice.
export const MOBILE_RELAY_HOST_ROWS_TOO_LARGE_RUNTIME_CAPABILITY =
  'mobile.relay-host-rows-too-large.v1' as const

// Stamped per connection on status.get, never in RUNTIME_CAPABILITIES: only an encrypted runtime-scope
// socket on a desktop that relays may send executionHost; older clients never see or send it.
export const RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY = 'runtime.client-relay.v1' as const

/** A desktop relays a phone to a server that mints delegated phone devices; each side advertises. */
export const MOBILE_RELAY_RUNTIME_CAPABILITIES = [
  DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY,
  DELEGATED_MOBILE_DEVICE_SYNC_ORIGIN_RUNTIME_CAPABILITY,
  DELEGATED_RUNTIME_DEVICES_RUNTIME_CAPABILITY,
  DELEGATED_RUNTIME_DEVICES_SSH_RUNTIME_CAPABILITY,
  DELEGATED_PHONE_SERVER_OFFER_RUNTIME_CAPABILITY,
  MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY,
  MOBILE_RELAY_PEER_BINDING_RUNTIME_CAPABILITY,
  MOBILE_RELAY_REDEEM_REFUSAL_CAPABILITY,
  MOBILE_RELAY_HOST_WORKTREE_DELTAS_RUNTIME_CAPABILITY,
  MOBILE_RELAY_HOSTS_CHANGED_EVENT_RUNTIME_CAPABILITY,
  MOBILE_RELAY_HOST_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY,
  // Why: the main-owned paired-server rows producer still reads full lists and never marks a server too
  // large, so those builds claim neither.
  ...(ORCA_SIDEBAR_INPUTS_IS_MAIN
    ? []
    : ([
        MOBILE_RELAY_HOST_ROWS_SERVER_DELTA_RUNTIME_CAPABILITY,
        MOBILE_RELAY_HOST_ROWS_TOO_LARGE_RUNTIME_CAPABILITY
      ] as const))
] as const
