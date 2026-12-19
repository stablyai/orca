import { describe, expect, it } from 'vitest'
import {
  loopbackPairingConnectionDependency,
  refusesLoopbackPairing,
  savedLoopbackPairingRoute
} from './loopback-pairing-route'

function savedServer(endpoint: string, connectionDependency?: 'ssh-tunnel') {
  return {
    endpoints: [{ id: 'ws', endpoint }],
    preferredEndpointId: 'ws',
    ...(connectionDependency ? { connectionDependency } : {})
  }
}

describe('loopback pairing route', () => {
  it('refuses a loopback link unless the user names how this device reaches it', () => {
    expect(refusesLoopbackPairing('loopback', undefined)).toBe(true)
    expect(refusesLoopbackPairing('loopback', true)).toBe(true)
    expect(refusesLoopbackPairing('loopback', 'same-machine')).toBe(true)
    expect(refusesLoopbackPairing('loopback', 'this-computer')).toBe(false)
    expect(refusesLoopbackPairing('loopback', 'ssh-tunnel')).toBe(false)
    expect(refusesLoopbackPairing('lan', undefined)).toBe(false)
  })

  it('saves a tunnel dependency only for a loopback link reached through a tunnel', () => {
    expect(loopbackPairingConnectionDependency('loopback', 'ssh-tunnel')).toEqual({
      connectionDependency: 'ssh-tunnel'
    })
    expect(loopbackPairingConnectionDependency('loopback', 'this-computer')).toEqual({})
    expect(loopbackPairingConnectionDependency('tailscale', 'ssh-tunnel')).toEqual({})
  })

  it('lets a re-pair reuse loopback only for a server already saved at a loopback address', () => {
    expect(savedLoopbackPairingRoute(savedServer('ws://127.0.0.1:6768', 'ssh-tunnel'))).toBe(
      'ssh-tunnel'
    )
    expect(savedLoopbackPairingRoute(savedServer('ws://127.0.0.1:6768'))).toBe('this-computer')
    expect(savedLoopbackPairingRoute(savedServer('ws://[::1]:6768'))).toBe('this-computer')
    expect(savedLoopbackPairingRoute(savedServer('ws://192.168.1.20:6768'))).toBeUndefined()
  })

  it('recognizes a loopback server saved on a default port', () => {
    expect(savedLoopbackPairingRoute(savedServer('ws://localhost:80'))).toBe('this-computer')
    expect(savedLoopbackPairingRoute(savedServer('wss://localhost:443'))).toBe('this-computer')
    expect(savedLoopbackPairingRoute(savedServer('ws://localhost'))).toBe('this-computer')
    expect(savedLoopbackPairingRoute(savedServer('wss://localhost', 'ssh-tunnel'))).toBe(
      'ssh-tunnel'
    )
    expect(savedLoopbackPairingRoute(savedServer('https://localhost'))).toBeUndefined()
    expect(savedLoopbackPairingRoute(savedServer('wss://example.com'))).toBeUndefined()
  })
})
