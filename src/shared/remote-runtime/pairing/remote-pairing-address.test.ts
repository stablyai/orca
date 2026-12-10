import { describe, expect, it } from 'vitest'
import { classifyRemotePairingHostname } from './remote-pairing-address'

describe('classifyRemotePairingHostname', () => {
  it('labels shared CGNAT space as VPN without attributing it to Tailscale', () => {
    expect(classifyRemotePairingHostname('100.96.0.2')).toBe('vpn')
    expect(classifyRemotePairingHostname('[::ffff:100.64.0.5]')).toBe('vpn')
    expect(classifyRemotePairingHostname('node.example.ts.net')).toBe('tailscale')
  })

  it('treats only IPv6 literals in fc00::/7 and fe80::/10 as LAN, never DNS names', () => {
    expect(classifyRemotePairingHostname('[fd12:3456::1]')).toBe('lan')
    expect(classifyRemotePairingHostname('fe80::1')).toBe('lan')
    expect(classifyRemotePairingHostname('fdab.example.com')).toBe('public')
    expect(classifyRemotePairingHostname('fe80.example.org')).toBe('public')
    expect(classifyRemotePairingHostname('fcab.dev')).toBe('public')
  })
})
