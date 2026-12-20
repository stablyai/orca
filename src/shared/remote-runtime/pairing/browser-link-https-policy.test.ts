import { describe, expect, it } from 'vitest'
import {
  classifyBrowserLinkUrl,
  isBrowserLinkAllowedForUrl,
  isRuntimePairingHttpsOnlyEnabled
} from './browser-link-https-policy'

describe('classifyBrowserLinkUrl', () => {
  it('preserves the http and https schemes', () => {
    expect(classifyBrowserLinkUrl('http://192.168.1.20:6768/web-index.html')).toEqual({
      scheme: 'http',
      hostname: '192.168.1.20'
    })
    expect(classifyBrowserLinkUrl('https://orca.example.com/web-index.html')).toEqual({
      scheme: 'https',
      hostname: 'orca.example.com'
    })
  })

  it('rejects userinfo, port zero, fragments, raw controls, and lone surrogates', () => {
    expect(classifyBrowserLinkUrl('http://user@127.0.0.1/web-index.html')).toBeNull()
    expect(classifyBrowserLinkUrl('http://user:pass@127.0.0.1/web-index.html')).toBeNull()
    expect(classifyBrowserLinkUrl('http://127.0.0.1:0/web-index.html')).toBeNull()
    expect(classifyBrowserLinkUrl('http://127.0.0.1:00/web-index.html')).toBeNull()
    expect(classifyBrowserLinkUrl('http://127.0.0.1/web-index.html#fragment')).toBeNull()
    expect(classifyBrowserLinkUrl('http://127.0.0.1/web-index.html#pairing=synthetic')).toBeNull()
    expect(classifyBrowserLinkUrl('http://ho\tst/web-index.html')).toBeNull()
    expect(classifyBrowserLinkUrl('http://127.0.0.1/\npath')).toBeNull()
    expect(classifyBrowserLinkUrl(' http://127.0.0.1/web-index.html')).toBeNull()
    expect(classifyBrowserLinkUrl('http://127.0.0.1/web-index.html\u007f')).toBeNull()
    expect(classifyBrowserLinkUrl('http://127.0.0.1/\ud800')).toBeNull()
  })

  it('rejects ws, wss, unknown schemes, and garbage as browser links', () => {
    expect(classifyBrowserLinkUrl('ws://127.0.0.1:6768')).toBeNull()
    expect(classifyBrowserLinkUrl('wss://orca.example.com')).toBeNull()
    expect(classifyBrowserLinkUrl('ftp://127.0.0.1')).toBeNull()
    expect(classifyBrowserLinkUrl('custom://host')).toBeNull()
    expect(classifyBrowserLinkUrl('not a url')).toBeNull()
  })
})

describe('isBrowserLinkAllowedForUrl', () => {
  it('allows http and https links for any host when HTTPS-only is off', () => {
    expect(isBrowserLinkAllowedForUrl('http://192.168.1.20:6768/web-index.html', false)).toBe(true)
    expect(isBrowserLinkAllowedForUrl('http://orca.example.com/web-index.html', false)).toBe(true)
    expect(isBrowserLinkAllowedForUrl('https://orca.example.com/web-index.html', false)).toBe(true)
  })

  it('accepts a valid single generated pairing fragment with encoded content', () => {
    const generated =
      'http://127.0.0.1:6768/web-index.html#pairing=orca%3A%2F%2Fpair%3Fcode%3Dsynthetic'
    expect(isBrowserLinkAllowedForUrl(generated, true)).toBe(true)
    expect(isBrowserLinkAllowedForUrl(generated, false)).toBe(true)
  })

  it('rejects empty, duplicate, and smuggled pairing fragment suffixes', () => {
    const base = 'http://127.0.0.1:6768/web-index.html'
    expect(isBrowserLinkAllowedForUrl(`${base}#pairing=`, true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl(`${base}#pairing=a&pairing=b`, true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl(`${base}#pairing=a&other=b`, true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl(`${base}#pairing=a\tb`, true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl(`${base}#pairing=a\nb`, true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl(`${base}#pairing=\ud800`, true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl(`${base}#pairing=%09`, true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl(`${base}#pairing=%0a`, true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl(`${base}#pairing=%00`, true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl(`${base}#pairing=%20`, true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl(`${base}#pairing=%7f`, true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl(`${base}#pairing=a%20b`, true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl(`${base}#pairing=%zz`, true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl(`${base}#pairing=%`, true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl(`${base}#x=1&pairing=synthetic`, true)).toBe(false)
  })

  it('tolerates only the generated pairing fragment, rejecting other direct-call shapes', () => {
    const generated = 'http://127.0.0.1:6768/web-index.html#pairing=synthetic'
    expect(isBrowserLinkAllowedForUrl(generated, true)).toBe(true)
    expect(isBrowserLinkAllowedForUrl(`${generated}#extra`, true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl('http://127.0.0.1/web-index.html#evil', true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl('http://user@127.0.0.1:6768/web-index.html', true)).toBe(
      false
    )
    expect(isBrowserLinkAllowedForUrl('http://user@127.0.0.1:6768/web-index.html', false)).toBe(
      false
    )
    expect(isBrowserLinkAllowedForUrl('http://127.0.0.1:0/web-index.html', true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl('http://127.0.0.1:00/web-index.html', false)).toBe(false)
    expect(isBrowserLinkAllowedForUrl('http://ho\tst/web-index.html', false)).toBe(false)
    expect(isBrowserLinkAllowedForUrl('http://127.0.0.1/\ud800', true)).toBe(false)
  })

  it('rejects non-browser-link schemes even when HTTPS-only is off', () => {
    expect(isBrowserLinkAllowedForUrl('ws://127.0.0.1:6768', false)).toBe(false)
    expect(isBrowserLinkAllowedForUrl('wss://orca.example.com', false)).toBe(false)
    expect(isBrowserLinkAllowedForUrl('not a url', false)).toBe(false)
  })

  it('allows literal loopback http links when HTTPS-only is on', () => {
    expect(isBrowserLinkAllowedForUrl('http://127.0.0.1:6768/web-index.html', true)).toBe(true)
    expect(isBrowserLinkAllowedForUrl('http://127.5.0.1/web-index.html', true)).toBe(true)
    expect(isBrowserLinkAllowedForUrl('http://[::1]:6768/web-index.html', true)).toBe(true)
    expect(isBrowserLinkAllowedForUrl('http://[0:0:0:0:0:0:0:1]/web-index.html', true)).toBe(true)
    expect(isBrowserLinkAllowedForUrl('http://[::ffff:127.0.0.1]/web-index.html', true)).toBe(true)
    expect(isBrowserLinkAllowedForUrl('http://[::ffff:7f00:1]/web-index.html', true)).toBe(true)
    expect(
      isBrowserLinkAllowedForUrl('http://[0:0:0:0:0:ffff:127.0.0.1]/web-index.html', true)
    ).toBe(true)
    expect(isBrowserLinkAllowedForUrl('http://2130706433/web-index.html', true)).toBe(true)
    expect(isBrowserLinkAllowedForUrl('http://localhost:6768/web-index.html', true)).toBe(true)
    expect(isBrowserLinkAllowedForUrl('http://foo.localhost/web-index.html', true)).toBe(true)
    expect(isBrowserLinkAllowedForUrl('http://foo.localhost./web-index.html', true)).toBe(true)
  })

  it('allows https links for any host when HTTPS-only is on', () => {
    expect(isBrowserLinkAllowedForUrl('https://orca.example.com/web-index.html', true)).toBe(true)
    expect(isBrowserLinkAllowedForUrl('https://192.168.1.20:6768/web-index.html', true)).toBe(true)
  })

  it('rejects DNS aliases that may resolve to loopback when HTTPS-only is on', () => {
    expect(isBrowserLinkAllowedForUrl('http://lvh.me/web-index.html', true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl('http://localtest.me/web-index.html', true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl('http://127.0.0.1.nip.io/web-index.html', true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl('http://localhost.localdomain/web-index.html', true)).toBe(
      false
    )
    expect(isBrowserLinkAllowedForUrl('http://ip6-localhost/web-index.html', true)).toBe(false)
  })

  it('rejects IPv4-compatible IPv6 embeddings of loopback when HTTPS-only is on', () => {
    expect(isBrowserLinkAllowedForUrl('http://[::127.0.0.1]/web-index.html', true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl('http://[::7f00:1]/web-index.html', true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl('http://[0:0:0:0:0:0:127.0.0.1]/web-index.html', true)).toBe(
      false
    )
    expect(isBrowserLinkAllowedForUrl('http://[0:0:0:0:0:0:0:1]/web-index.html', true)).toBe(true)
  })

  it('rejects non-loopback http, unknown schemes, and garbage when HTTPS-only is on', () => {
    expect(isBrowserLinkAllowedForUrl('http://192.168.1.20:6768/web-index.html', true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl('http://100.64.0.5/web-index.html', true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl('http://orca.example.com/web-index.html', true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl('http://myhost/web-index.html', true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl('http://[::ffff:192.168.1.20]/web-index.html', true)).toBe(
      false
    )
    expect(isBrowserLinkAllowedForUrl('ws://127.0.0.1:6768', true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl('wss://orca.example.com', true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl('ftp://127.0.0.1', true)).toBe(false)
    expect(isBrowserLinkAllowedForUrl('not a url', true)).toBe(false)
  })
})

describe('isRuntimePairingHttpsOnlyEnabled', () => {
  it('honors valid booleans and the absent default', () => {
    expect(isRuntimePairingHttpsOnlyEnabled(true)).toBe(true)
    expect(isRuntimePairingHttpsOnlyEnabled(false)).toBe(false)
    expect(isRuntimePairingHttpsOnlyEnabled(undefined)).toBe(false)
  })

  it('fails closed for malformed persisted values', () => {
    expect(isRuntimePairingHttpsOnlyEnabled('yes')).toBe(true)
    expect(isRuntimePairingHttpsOnlyEnabled('false')).toBe(true)
    expect(isRuntimePairingHttpsOnlyEnabled(1)).toBe(true)
    expect(isRuntimePairingHttpsOnlyEnabled(0)).toBe(true)
    expect(isRuntimePairingHttpsOnlyEnabled(null)).toBe(true)
    expect(isRuntimePairingHttpsOnlyEnabled({})).toBe(true)
  })
})
