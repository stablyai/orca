import { describe, expect, it } from 'vitest'
import { isHttpDefaultLocalIpv6 } from './http-default-local-host'

describe('isHttpDefaultLocalIpv6', () => {
  it('reads IPv4-compatible IPv6 addresses as their IPv4 address', () => {
    expect(isHttpDefaultLocalIpv6('[::7f00:1]')).toBe(true)
    expect(isHttpDefaultLocalIpv6('::7f00:1')).toBe(true)
    expect(isHttpDefaultLocalIpv6('::a00:1')).toBe(true)
    expect(isHttpDefaultLocalIpv6('::808:808')).toBe(false)
  })

  it('keeps IPv4-mapped and loopback forms local', () => {
    expect(isHttpDefaultLocalIpv6('::1')).toBe(true)
    expect(isHttpDefaultLocalIpv6('[::ffff:7f00:1]')).toBe(true)
    expect(isHttpDefaultLocalIpv6('[::ffff:808:808]')).toBe(false)
  })
})
