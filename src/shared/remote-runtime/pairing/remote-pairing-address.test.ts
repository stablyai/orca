import { describe, expect, it } from 'vitest'
import { classifyRemotePairingHostname } from './remote-pairing-address'

describe('classifyRemotePairingHostname', () => {
  it('treats only IPv6 literals in fc00::/7 and fe80::/10 as LAN, never DNS names', () => {
    expect(classifyRemotePairingHostname('[fd12:3456::1]')).toBe('lan')
    expect(classifyRemotePairingHostname('fe80::1')).toBe('lan')
    expect(classifyRemotePairingHostname('fdab.example.com')).toBe('public')
    expect(classifyRemotePairingHostname('fe80.example.org')).toBe('public')
    expect(classifyRemotePairingHostname('fcab.dev')).toBe('public')
  })

  it('treats only IPv4 literals in 127.0.0.0/8 as loopback, never DNS names', () => {
    expect(classifyRemotePairingHostname('127.8.9.10')).toBe('loopback')
    expect(classifyRemotePairingHostname('127.example.com')).toBe('public')
    expect(classifyRemotePairingHostname('127.net')).toBe('public')
  })
})
