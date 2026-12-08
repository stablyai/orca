import { describe, expect, it } from 'vitest'
import { getProxyUrlFromEnvironment } from './network-proxy'

describe('getProxyUrlFromEnvironment', () => {
  it('reads a scheme-less proxy value as the same HTTP proxy as its http:// spelling', () => {
    for (const [raw, expected] of [
      ['proxy.corp:3128', 'http://proxy.corp:3128'],
      ['10.0.0.5:3128', 'http://10.0.0.5:3128'],
      ['user:pass@[::1]:3128', 'http://user:pass@[::1]:3128']
    ]) {
      expect(getProxyUrlFromEnvironment({ http_proxy: raw })).toEqual({ ok: true, value: expected })
      expect(getProxyUrlFromEnvironment({ http_proxy: `http://${raw}` })).toEqual({
        ok: true,
        value: expected
      })
    }
  })

  it('keeps a value that already has a scheme without a second http:// prefix', () => {
    expect(getProxyUrlFromEnvironment({ http_proxy: 'http:/proxy.corp:3128' })).toEqual({
      ok: true,
      value: 'http://proxy.corp:3128'
    })
  })
})
