import { describe, expect, it } from 'vitest'
import { encodePairingOffer } from './pairing'
import { cleanPastedPairingCode } from './pasted-pairing-code'
import { classifyRemotePairingHostname, parseHostAccessLink } from './remote-pairing-address'

describe('classifyRemotePairingHostname', () => {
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

describe('a pasted access link', () => {
  it('reads the same through line breaks and quotes, but is never picked out of a message', () => {
    const link = encodePairingOffer({
      v: 2,
      endpoint: 'ws://192.168.1.20:6768',
      deviceToken: 'device-token',
      publicKeyB64: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc='
    })
    const wrapped = link.replace(/.{40}/g, '$&\n  ')

    for (const pasted of [
      wrapped,
      `"${link}"`,
      // Why: Notes and Messages turn typed quotes into curly ones.
      `\u201c${link}\u201d`,
      `<${wrapped}>`,
      `" <${link}> "`,
      wrapped.slice('orca://pair?code='.length)
    ]) {
      expect(parseHostAccessLink(cleanPastedPairingCode(pasted))).toMatchObject({
        ok: true,
        value: { displayEndpoint: '192.168.1.20:6768' }
      })
    }
    for (const message of [`Use this: ${link}`, `${link} #do not connect`]) {
      expect(parseHostAccessLink(cleanPastedPairingCode(message)).ok).toBe(false)
    }
  })
})
