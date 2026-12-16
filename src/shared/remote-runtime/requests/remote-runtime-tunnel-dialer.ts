import type { createConnection } from 'node:net'
import type { Duplex } from 'node:stream'
import { remoteRuntimeConnectOptions } from '../remote-runtime-connect-bound'
import { REMOTE_RUNTIME_MAX_WEBSOCKET_FRAME_BYTES } from '../remote-runtime-memory-limits'

/** Paired servers that dial out to this Orca (joined workers) are reached at
 *  `ws://<tunnel id>.worker-tunnel.invalid:<port>`; `.invalid` never resolves, so nothing else
 *  can answer for them. */
export const WORKER_TUNNEL_HOST_SUFFIX = '.worker-tunnel.invalid'

type TunnelDialer = (tunnelId: string) => Duplex

let dialer: TunnelDialer | null = null

/** Installed by the coordinator's worker tunnels; null removes it. */
export function setWorkerTunnelDialer(next: TunnelDialer | null): void {
  dialer = next
}

export function workerTunnelEndpoint(tunnelId: string, port: number): string {
  return `ws://${tunnelId}${WORKER_TUNNEL_HOST_SUFFIX}:${port}`
}

function tunnelIdOf(endpoint: string): string | null {
  try {
    const host = new URL(endpoint).hostname.toLowerCase()
    return host.endsWith(WORKER_TUNNEL_HOST_SUFFIX)
      ? host.slice(0, -WORKER_TUNNEL_HOST_SUFFIX.length) || null
      : null
  } catch {
    return null
  }
}

/** ws options that route a tunnel endpoint through its worker's tunnel; empty for any other. */
export function workerTunnelConnectOptions(endpoint: string): {
  createConnection?: typeof createConnection
} {
  const tunnelId = tunnelIdOf(endpoint)
  if (tunnelId === null) {
    return {}
  }
  const open = (): Duplex => {
    if (!dialer) {
      throw Object.assign(new Error('No worker tunnels on this Orca'), { code: 'ECONNREFUSED' })
    }
    return dialer(tunnelId)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ws and http only read, write, end, destroy and the optional socket setters a TunnelStream provides; a Duplex is what Node's http client accepts from createConnection.
  return { createConnection: open as unknown as typeof createConnection }
}

/** The connect options for one paired-runtime socket, routed through a worker tunnel when the
 *  endpoint names one. */
export function remoteRuntimeSocketOptions(
  endpoint: string,
  options?: { perMessageDeflate?: boolean },
  connectTimeoutMs?: number
) {
  return remoteRuntimeConnectOptions(
    {
      maxPayload: REMOTE_RUNTIME_MAX_WEBSOCKET_FRAME_BYTES,
      ...options,
      ...workerTunnelConnectOptions(endpoint)
    },
    connectTimeoutMs
  )
}
