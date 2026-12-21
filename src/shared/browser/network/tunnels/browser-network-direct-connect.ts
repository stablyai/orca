import { connect, type LookupFunction, type Socket } from 'node:net'
import type { BrowserNetworkTunnelOpen } from './browser-network-tunnel-protocol'

// WSL/SSH guests and slow networks can answer a TCP handshake after Node's 250 ms per-address window.
const BROWSER_NETWORK_DIRECT_CONNECT_ATTEMPT_TIMEOUT_MS = 1000

export function connectBrowserNetworkDirectTarget(
  target: BrowserNetworkTunnelOpen,
  lookup?: LookupFunction
): Socket {
  return connect({
    ...target,
    allowHalfOpen: true,
    autoSelectFamilyAttemptTimeout: BROWSER_NETWORK_DIRECT_CONNECT_ATTEMPT_TIMEOUT_MS,
    ...(lookup ? { lookup } : {})
  })
}
