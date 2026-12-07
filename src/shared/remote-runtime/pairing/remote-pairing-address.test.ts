import { describe, expect, it } from 'vitest'
import { classifyRemotePairingHostname } from './remote-pairing-address'

describe('classifyRemotePairingHostname', () => {
  it('treats IPv4 link-local 169.254.0.0/16 as LAN, like fe80::/10', () => {
    expect(classifyRemotePairingHostname('169.254.10.20')).toBe('lan')
    expect(classifyRemotePairingHostname('169.253.10.20')).toBe('public')
  })

  it('treats only IPv6 literals in fc00::/7 and fe80::/10 as LAN, never DNS names', () => {
    expect(classifyRemotePairingHostname('[fd12:3456::1]')).toBe('lan')
    expect(classifyRemotePairingHostname('fe80::1')).toBe('lan')
    expect(classifyRemotePairingHostname('fdab.example.com')).toBe('public')
    expect(classifyRemotePairingHostname('fe80.example.org')).toBe('public')
    expect(classifyRemotePairingHostname('fcab.dev')).toBe('public')
  })
})
