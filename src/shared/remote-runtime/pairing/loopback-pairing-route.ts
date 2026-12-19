import {
  classifyRemotePairingHostname,
  type RemotePairingEndpointKind
} from './remote-pairing-address'

/** How this device reaches a loopback pairing address: a tunnel it keeps open, or a server on this computer. */
export type LoopbackPairingRoute = 'ssh-tunnel' | 'this-computer'

export function isLoopbackPairingRoute(value: unknown): value is LoopbackPairingRoute {
  return value === 'ssh-tunnel' || value === 'this-computer'
}

// Why: a loopback link made for another device dials this one, so it is refused unless the user names a route.
export function refusesLoopbackPairing(
  endpointKind: RemotePairingEndpointKind,
  route: unknown
): boolean {
  return endpointKind === 'loopback' && !isLoopbackPairingRoute(route)
}

// Why no new connectionDependency value: older builds' schemas reject unknown values, and a server on
// this computer needs nothing kept open, so it is saved like any directly reachable server.
export function loopbackPairingConnectionDependency(
  endpointKind: RemotePairingEndpointKind,
  route: unknown
): { connectionDependency?: 'ssh-tunnel' } {
  return endpointKind === 'loopback' && route === 'ssh-tunnel'
    ? { connectionDependency: 'ssh-tunnel' }
    : {}
}

/** The route a saved server was added with, so re-pairing it accepts the same kind of loopback link. */
export function savedLoopbackPairingRoute(environment: {
  connectionDependency?: 'ssh-tunnel'
  endpoints: { id: string; endpoint: string }[]
  preferredEndpointId: string
}): LoopbackPairingRoute | undefined {
  if (environment.connectionDependency === 'ssh-tunnel') {
    return 'ssh-tunnel'
  }
  return preferredEndpointIsLoopback(environment) ? 'this-computer' : undefined
}

// Why not getPreferredLoopbackRuntimePort: it needs an explicit port, and ws://localhost (port 80) or
// wss://localhost (443) leave URL.port empty, which would refuse the re-pair of such a server.
function preferredEndpointIsLoopback(environment: {
  endpoints: { id: string; endpoint: string }[]
  preferredEndpointId: string
}): boolean {
  const endpoint = environment.endpoints.find(
    (entry) => entry.id === environment.preferredEndpointId
  )
  if (!endpoint) {
    return false
  }
  try {
    const url = new URL(endpoint.endpoint)
    return (
      (url.protocol === 'ws:' || url.protocol === 'wss:') &&
      classifyRemotePairingHostname(url.hostname) === 'loopback'
    )
  } catch {
    return false
  }
}
