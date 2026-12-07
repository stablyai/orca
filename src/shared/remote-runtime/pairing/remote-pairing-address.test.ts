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
})

describe('classifyRemotePairingHostname private IPv4 ranges', () => {
  it('treats a host as a private IPv4 address only when every label is a number, never a DNS name', () => {
    expect(classifyRemotePairingHostname('10.0.0.1e0')).toBe('public')
    expect(classifyRemotePairingHostname('10.0.0.1')).toBe('lan')
  })
})
