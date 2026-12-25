import { describe, expect, it } from 'vitest'
import { PAIRING_OFFER_VERSION } from '../pairing/mobile-relay-pairing-offer'
import { encodePairingOffer } from '../pairing/pairing'
import { getEphemeralVmRecipeResultWarnings } from './ephemeral-vm-recipe-diagnostics'

function isWarned(endpoint: string): boolean {
  const pairingCode = encodePairingOffer({
    v: PAIRING_OFFER_VERSION,
    endpoint,
    deviceToken: 'token',
    publicKeyB64: 'key'
  })
  return getEphemeralVmRecipeResultWarnings({
    schemaVersion: 1,
    pairingCode,
    projectRoot: '/workspace'
  }).some((warning) => warning.id === 'recipe.result.endpoint.public_ws')
}

describe('getEphemeralVmRecipeResultWarnings public ws:// endpoint', () => {
  it('warns for public hosts, not for private IPv6 literals or local names', () => {
    const endpoints = [
      'ws://fd-vm.example.com:8080',
      'ws://fd.acme.io:8080',
      'ws://[2001:db8::1]:8080',
      'ws://[fc00::1]:8080',
      'ws://[fd00::1]:8080',
      'ws://[fd12:3456::1]:8080',
      'ws://[fe80::1]:8080',
      'ws://[::1]:8080',
      'ws://fd-box.localhost.:8080',
      'ws://fd-box.local.:8080',
      'ws://192.168.1.5:8080',
      'ws://100.101.102.103:6768',
      'ws://100.64.0.1:6768',
      'ws://100.127.255.254:6768',
      'ws://100.63.255.255:6768',
      'ws://100.128.0.1:6768'
    ]

    expect(endpoints.filter(isWarned)).toEqual([
      'ws://fd-vm.example.com:8080',
      'ws://fd.acme.io:8080',
      'ws://[2001:db8::1]:8080',
      'ws://100.63.255.255:6768',
      'ws://100.128.0.1:6768'
    ])
  })
})
