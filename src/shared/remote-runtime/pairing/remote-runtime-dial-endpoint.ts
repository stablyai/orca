import type { PairedRuntimeConnection } from './paired-runtime-connection'

type DialEndpointResolver = (connection: PairedRuntimeConnection) => string | null

let resolver: DialEndpointResolver | null = null

/** Lets this process reach a server at another of its addresses; unset, every dial uses the paired one. */
export function setDialEndpointResolver(next: DialEndpointResolver | null): void {
  resolver = next
}

/** Where to open a socket. `connection.endpoint` stays the server's identity in caches and keys. */
export function resolveDialEndpoint(connection: PairedRuntimeConnection): string {
  const routed = connection.dialsOwnEndpoint ? null : resolver?.(connection)
  return routed ?? connection.endpoint
}
