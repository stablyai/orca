/** Main → renderer: a server's saved addresses, or the one in use, changed. */
export const RUNTIME_ENVIRONMENT_ADDRESSES_CHANGED_CHANNEL = 'runtimeEnvironments:addressesChanged'

/** The address the server was paired at. It can move in the list but not leave it. */
export const PAIRED_ADDRESS_ID = 'paired'

export const MAX_SERVER_ADDRESSES = 8
const DEFAULT_SERVER_PORT = '6768'

export type RuntimeEnvironmentAddresses = {
  environmentId: string
  /** Best first. Only the host: an address's path can hold a relay's secret. */
  addresses: { id: string; host: string }[]
  /** The one address to use whatever happens; null picks automatically. */
  pinnedId: string | null
  activeId: string
}

export type RuntimeEnvironmentAddressChange =
  | { kind: 'add'; address: string }
  | { kind: 'remove'; id: string }
  | { kind: 'move'; id: string; by: -1 | 1 }
  | { kind: 'pin'; id: string | null }

export type RuntimeEnvironmentAddressFailure =
  | 'invalid'
  | 'duplicate'
  | 'too-many'
  | 'unreachable'
  | 'different-server'

export type RuntimeEnvironmentAddressChangeResult =
  | { ok: true; addresses: RuntimeEnvironmentAddresses }
  | { ok: false; reason: RuntimeEnvironmentAddressFailure }

/** A typed address as an endpoint: a bare host means ws:// on Orca's default port. */
export function parseServerAddress(input: string): string | null {
  const text = input.trim()
  const hasScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(text)
  let url: URL
  try {
    url = new URL(hasScheme ? text : `ws://${text}`)
  } catch {
    return null
  }
  if (!['ws:', 'wss:'].includes(url.protocol) || url.hash || url.username || url.password) {
    return null
  }
  // URL drops port 80 from ws:, so look for it in what was typed.
  if (!hasScheme && !url.port && !/^[^/?]*:80(?:[/?]|$)/.test(text)) {
    url.port = DEFAULT_SERVER_PORT
  }
  return url.toString()
}

export function serverAddressHost(endpoint: string): string {
  try {
    return new URL(endpoint).host
  } catch {
    return endpoint
  }
}
