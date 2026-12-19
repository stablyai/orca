import { classifyRemotePairingHostname } from './pairing/remote-pairing-address'
import { REMOTE_RUNTIME_CONNECT_FAILURE_PHRASE } from './remote-runtime-connect-bound'
import { isTailscaleEndpoint } from './remote-runtime-tailscale-hint'

/** Pure guidance shared by desktop/web presentation paths; keep copy out of error constructors consumed by CLI/logs/mobile. */

const TAILSCALE_DOWNLOAD_URL = 'https://tailscale.com/download'

// Only unreachable-runtime errors have a Tailscale remedy; preserve auth/protocol errors.
export const REMOTE_RUNTIME_UNREACHABLE_RE =
  /could not connect to the remote orca runtime|remote orca runtime closed the connection|timed out (?:waiting for|while connecting to) the remote orca runtime/i

/** Tailnet endpoints need reachability guidance; saved tokens survive restarts, so re-pair only for new devices. */
const TAILNET_ENDPOINT_HINT =
  "The server may be offline on your tailnet, or its Tailscale Funnel reverted to tailnet-only. Confirm it's reachable; re-pair only when adding a new device, since already-paired devices reconnect with their saved token."

const OTHER_NETWORK_HINT = `If the server is on another network, connect both devices to Tailscale and pair using its Tailscale address (100.x or a *.ts.net name). See ${TAILSCALE_DOWNLOAD_URL}.`

const LOCAL_NETWORK_HINT = `This is a local network address. Check that this device can reach the server’s network. If you use Tailscale, pair with the server’s Tailscale address (100.x or *.ts.net). See ${TAILSCALE_DOWNLOAD_URL}.`

function localNetworkOrigin(endpoint: string | null | undefined): string | null {
  if (!endpoint) {
    return null
  }
  try {
    const url = new URL(endpoint)
    // Only a parsed private IP is displayable here. The origin omits credentials, path and query.
    return (url.protocol === 'ws:' || url.protocol === 'wss:') &&
      classifyRemotePairingHostname(url.hostname) === 'lan'
      ? url.origin
      : null
  } catch {
    return null
  }
}

export function withRemoteRuntimeConnectionHint(
  message: string,
  endpoint: string | null | undefined
): string {
  if (!REMOTE_RUNTIME_UNREACHABLE_RE.test(message)) {
    return message
  }
  // Deduplicate exact hint suffixes; the endpoint itself may contain “tailscale”.
  if (
    message.endsWith(TAILNET_ENDPOINT_HINT) ||
    message.endsWith(OTHER_NETWORK_HINT) ||
    message.endsWith(LOCAL_NETWORK_HINT)
  ) {
    return message
  }
  if (isTailscaleEndpoint(endpoint)) {
    return `${message} ${TAILNET_ENDPOINT_HINT}`
  }
  const origin = localNetworkOrigin(endpoint)
  if (!origin) {
    return `${message} ${OTHER_NETWORK_HINT}`
  }
  const named = message.startsWith(`${REMOTE_RUNTIME_CONNECT_FAILURE_PHRASE} at ${origin}:`)
    ? message
    : `${message} Quibo tried ${origin}.`
  return `${named} ${LOCAL_NETWORK_HINT}`
}
