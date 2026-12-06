import { describe, expect, it } from 'vitest'
import { isLoopbackAddress, isLoopbackEndpoint } from './loopback-address'

describe('loopback addresses', () => {
  it('recognizes IPv4 127/8, ::1, IPv4-mapped loopback and localhost', () => {
    for (const address of [
      '127.0.0.1',
      '127.1.2.3',
      '::1',
      '[::1]',
      '::ffff:127.0.0.1',
      'localhost',
      'LOCALHOST',
      'app.localhost'
    ]) {
      expect(isLoopbackAddress(address)).toBe(true)
    }
  })

  it('rejects everything else', () => {
    for (const address of [
      '192.168.1.2',
      '10.0.0.1',
      '128.0.0.1',
      '169.254.1.1',
      'fe80::1',
      '::2',
      'example.test',
      '1.2.3'
    ]) {
      expect(isLoopbackAddress(address)).toBe(false)
    }
  })

  it('reads the host of a WebSocket endpoint, including URL-serialized mapped IPv6', () => {
    expect(isLoopbackEndpoint('ws://127.0.0.1:6800')).toBe(true)
    expect(isLoopbackEndpoint('ws://[::ffff:127.0.0.1]:6768')).toBe(true)
    expect(isLoopbackEndpoint('ws://[::1]:6768')).toBe(true)
    expect(isLoopbackEndpoint('ws://192.168.1.5:6768')).toBe(false)
    expect(isLoopbackEndpoint('not a url')).toBe(false)
  })
})
