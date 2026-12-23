import { describe, expect, it, vi } from 'vitest'
import { encodePairingOffer } from './pairing'
import { parseRemotePairDeepLink } from './pairing-deep-link'

const VALID_PUBLIC_KEY = Buffer.alloc(32, 7).toString('base64')
const validLink = encodePairingOffer({
  v: 2,
  endpoint: 'ws://192.168.1.25:41000/runtime',
  deviceToken: 'tok-123',
  publicKeyB64: VALID_PUBLIC_KEY,
  scope: 'runtime'
})

function toBase64Url(payload: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(payload), 'utf-8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

function rawLink(payload: Record<string, unknown>): string {
  return `orca://pair?code=${toBase64Url(payload)}`
}

describe('parseRemotePairDeepLink', () => {
  it('keeps the access link and sanitizes optional name and source params', () => {
    const link = `${validLink}&name=${encodeURIComponent(`  Work${String.fromCharCode(7)} station${String.fromCharCode(0x200b)}  `)}&source=Example-App`
    const result = parseRemotePairDeepLink(link)
    expect(result).toMatchObject({
      ok: true,
      accessLink: link,
      name: 'Work station',
      source: 'example-app',
      displayEndpoint: '192.168.1.25:41000',
      endpointKind: 'lan'
    })
  })

  it('caps name length, drops control-only names and rejects malformed sources', () => {
    const longName = 'a'.repeat(120)
    expect(
      parseRemotePairDeepLink(
        `${validLink}&name=${encodeURIComponent(String.fromCharCode(7) + String.fromCharCode(0x200b))}`
      )
    ).toMatchObject({ ok: true, name: null })
    expect(parseRemotePairDeepLink(`${validLink}&name=${longName}`)).toMatchObject({
      ok: true,
      name: 'a'.repeat(80)
    })
    expect(parseRemotePairDeepLink(`${validLink}&source=bad%20source`)).toMatchObject({
      ok: true,
      source: null
    })
  })

  it('ignores other deep links and rejects malformed pair links without echoing the code', () => {
    expect(parseRemotePairDeepLink('orca://bot/abc')).toBeNull()
    expect(parseRemotePairDeepLink('orca://pairing?code=abc')).toBeNull()
    expect(parseRemotePairDeepLink('not a link')).toBeNull()
    expect(parseRemotePairDeepLink(`orca://pair/extra?code=abc`)).toMatchObject({
      ok: false,
      kind: 'invalid-input'
    })
    const secret = 'SECRET-PAIRING-CODE'
    const invalid = parseRemotePairDeepLink(`orca://pair?code=${secret}`)
    expect(invalid).toMatchObject({ ok: false, kind: 'incomplete-code' })
    expect(invalid && !invalid.ok ? invalid.message : '').not.toContain(secret)
  })

  it('reports mobile-only, expired and non-connectable links as typed failures', () => {
    const offer = {
      v: 2 as const,
      endpoint: 'ws://192.168.1.25:41000/runtime',
      deviceToken: 'tok-123',
      publicKeyB64: VALID_PUBLIC_KEY
    }
    expect(parseRemotePairDeepLink(rawLink({ ...offer, scope: 'mobile' }))).toMatchObject({
      ok: false,
      kind: 'mobile-only'
    })
    expect(
      parseRemotePairDeepLink(
        rawLink({
          ...offer,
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
        })
      )
    ).toMatchObject({ ok: false, kind: 'expired-link' })
    expect(
      parseRemotePairDeepLink(
        encodePairingOffer({
          ...offer,
          endpoint: 'ws://0.0.0.0:41000/runtime'
        })
      )
    ).toMatchObject({ ok: false, kind: 'non-connectable-destination' })
  })

  it('never logs the link or its code', () => {
    const spies = (['log', 'info', 'warn', 'error'] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(() => {})
    )
    parseRemotePairDeepLink(`${validLink}&name=Example`)
    parseRemotePairDeepLink('orca://pair?code=SECRET-PAIRING-CODE')
    expect(spies.every((spy) => spy.mock.calls.length === 0)).toBe(true)
    spies.forEach((spy) => spy.mockRestore())
  })
})
