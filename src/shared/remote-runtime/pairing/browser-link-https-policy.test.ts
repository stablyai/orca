import { describe, expect, it } from 'vitest'
import { isBrowserLinkAllowedForEndpoint } from './browser-link-https-policy'

describe('isBrowserLinkAllowedForEndpoint', () => {
  it('allows every endpoint when HTTPS-only is off', () => {
    expect(isBrowserLinkAllowedForEndpoint('ws://192.168.1.20:6768', false)).toBe(true)
    expect(isBrowserLinkAllowedForEndpoint('ws://100.64.0.5:6768', false)).toBe(true)
    expect(isBrowserLinkAllowedForEndpoint('not a url', false)).toBe(true)
  })

  it('allows loopback endpoints over plain HTTP when HTTPS-only is on', () => {
    expect(isBrowserLinkAllowedForEndpoint('ws://127.0.0.1:6768', true)).toBe(true)
    expect(isBrowserLinkAllowedForEndpoint('ws://127.5.0.1:6768', true)).toBe(true)
    expect(isBrowserLinkAllowedForEndpoint('ws://[::1]:6768', true)).toBe(true)
    expect(isBrowserLinkAllowedForEndpoint('ws://localhost:6768', true)).toBe(true)
  })

  it('allows secure endpoints outside loopback when HTTPS-only is on', () => {
    expect(isBrowserLinkAllowedForEndpoint('wss://orca.example.com', true)).toBe(true)
    expect(isBrowserLinkAllowedForEndpoint('wss://192.168.1.20:6768', true)).toBe(true)
  })

  it('blocks plain HTTP outside loopback when HTTPS-only is on', () => {
    expect(isBrowserLinkAllowedForEndpoint('ws://192.168.1.20:6768', true)).toBe(false)
    expect(isBrowserLinkAllowedForEndpoint('ws://100.64.0.5:6768', true)).toBe(false)
    expect(isBrowserLinkAllowedForEndpoint('ws://orca.example.com:6768', true)).toBe(false)
    expect(isBrowserLinkAllowedForEndpoint('ws://myhost:6768', true)).toBe(false)
    expect(isBrowserLinkAllowedForEndpoint('not a url', true)).toBe(false)
  })
})
