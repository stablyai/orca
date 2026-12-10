import { describe, expect, it } from 'vitest'
import { encodePairingOffer } from './pairing'
import { classifyRemotePairingHostname, parseHostAccessLink } from './remote-pairing-address'

function toBase64Url(payload: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(payload), 'utf-8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

const VALID_PUBLIC_KEY = Buffer.alloc(32, 7).toString('base64')

describe('classifyRemotePairingHostname', () => {
  it('treats IPv4 link-local 169.254.0.0/16 as LAN, like fe80::/10', () => {
    expect(classifyRemotePairingHostname('169.254.10.20')).toBe('lan')
    expect(classifyRemotePairingHostname('169.253.10.20')).toBe('public')
  })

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

  it('treats a 127. host as loopback only when it is an IPv4 address, never a DNS name', () => {
    expect(classifyRemotePairingHostname('127.example.com')).toBe('public')
    expect(classifyRemotePairingHostname('127.0x1')).toBe('loopback')
  })

  it('treats a host as a private IPv4 address only when every label is a number, never a DNS name', () => {
    expect(classifyRemotePairingHostname('10.0.0.1e0')).toBe('public')
    expect(classifyRemotePairingHostname('10.0.0.1')).toBe('lan')
  })
})

describe('parseHostAccessLink', () => {
  const validLink = encodePairingOffer({
    v: 2,
    endpoint: 'ws://192.168.1.25:41000/runtime',
    deviceToken: 'tok-123',
    publicKeyB64: VALID_PUBLIC_KEY,
    scope: 'runtime'
  })

  it('distinguishes copy/paste and payload failure modes instead of collapsing them to invalid-input', () => {
    const bareValidCode = validLink.slice('orca://pair?code='.length)
    expect(parseHostAccessLink(validLink)).toMatchObject({ ok: true })
    expect(parseHostAccessLink(bareValidCode)).toMatchObject({ ok: true })
    expect(parseHostAccessLink(`'${validLink}'`)).toMatchObject({
      ok: false,
      kind: 'extra-text-or-quotes'
    })
    expect(parseHostAccessLink(`${bareValidCode}'`)).toMatchObject({
      ok: false,
      kind: 'extra-text-or-quotes'
    })
    expect(parseHostAccessLink(`'${bareValidCode}`)).toMatchObject({
      ok: false,
      kind: 'extra-text-or-quotes'
    })
    expect(parseHostAccessLink(`Pairing URL: ${validLink}`)).toMatchObject({
      ok: false,
      kind: 'extra-text-or-quotes'
    })
    expect(parseHostAccessLink(`${validLink.slice(0, 32)} ${validLink.slice(32)}`)).toMatchObject({
      ok: false,
      kind: 'whitespace-in-code'
    })
    expect(parseHostAccessLink(validLink.slice(0, 35))).toMatchObject({
      ok: false,
      kind: 'incomplete-code'
    })

    const expiredMobileLink = `orca://pair?code=${toBase64Url({
      v: 2,
      endpoint: 'ws://192.168.1.25:41000/runtime',
      deviceToken: 'tok-123',
      publicKeyB64: VALID_PUBLIC_KEY,
      scope: 'mobile',
      relay: {
        v: 1,
        directorUrl: 'https://relay.example.com',
        cellUrl: 'https://cell.example.com',
        assignmentEpoch: 1,
        relayHostId: 'AAAAAAAAAAAAAAAA',
        inviteToken: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        e2eeFraming: 2,
        inviteExpiresAt: 1_700_000_000_000
      }
    })}`
    expect(parseHostAccessLink(expiredMobileLink)).toMatchObject({
      ok: false,
      kind: 'mobile-only'
    })

    const expiredRelayLink = `orca://pair?code=${toBase64Url({
      v: 2,
      endpoint: 'ws://192.168.1.25:41000/runtime',
      deviceToken: 'tok-123',
      publicKeyB64: VALID_PUBLIC_KEY,
      relay: {
        v: 1,
        directorUrl: 'https://relay.example.com',
        cellUrl: 'https://cell.example.com',
        assignmentEpoch: 1,
        relayHostId: 'AAAAAAAAAAAAAAAA',
        inviteToken: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        e2eeFraming: 2,
        inviteExpiresAt: 1_700_000_000_000
      }
    })}`
    expect(parseHostAccessLink(expiredRelayLink)).toMatchObject({
      ok: false,
      kind: 'expired-link'
    })

    const wrongVersionLink = `orca://pair?code=${toBase64Url({
      v: 99,
      endpoint: 'ws://192.168.1.25:41000/runtime',
      deviceToken: 'tok-123',
      publicKeyB64: VALID_PUBLIC_KEY
    })}`
    expect(parseHostAccessLink(wrongVersionLink)).toMatchObject({
      ok: false,
      kind: 'unsupported-version'
    })

    const missingFieldsLink = `orca://pair?code=${toBase64Url({
      v: 2,
      endpoint: 'ws://192.168.1.25:41000/runtime'
    })}`
    expect(parseHostAccessLink(missingFieldsLink)).toMatchObject({
      ok: false,
      kind: 'incompatible-payload'
    })

    expect(parseHostAccessLink('not a pairing link')).toMatchObject({
      ok: false,
      kind: 'invalid-input'
    })
  })
})
