import { describe, expect, it } from 'vitest'
import {
  buildConfiguredProxyEnv,
  getProxyBypassRulesFromEnvironment,
  getProxyUrlFromEnvironment
} from './network-proxy'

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

  it('skips whitespace-only proxy env vars and falls through to later keys', () => {
    expect(
      getProxyUrlFromEnvironment({ HTTPS_PROXY: '   ', HTTP_PROXY: 'http://proxy.corp:3128' })
    ).toEqual({
      ok: true,
      value: 'http://proxy.corp:3128'
    })
    expect(getProxyUrlFromEnvironment({ HTTPS_PROXY: '   ' })).toEqual({ ok: true, value: '' })
  })

  it('hands Chromium a socks5h proxy as socks5, the only spelling it can use', () => {
    for (const [raw, expected] of [
      ['socks5h://127.0.0.1:1080', 'socks5://127.0.0.1:1080'],
      ['SOCKS5H://user:pw@proxy.corp:1080', 'socks5://user:pw@proxy.corp:1080']
    ]) {
      expect(getProxyUrlFromEnvironment({ ALL_PROXY: raw })).toEqual({ ok: true, value: expected })
    }
  })
})

describe('buildConfiguredProxyEnv', () => {
  it('names a default port, which curl and git would otherwise read as 1080', () => {
    for (const [saved, expected] of [
      ['http://user:pw@proxy.corp:80', 'http://user:pw@proxy.corp:80'],
      ['http://[::1]', 'http://[::1]:80'],
      ['https://proxy.corp', 'https://proxy.corp:443'],
      ['http://proxy.corp:3128', 'http://proxy.corp:3128'],
      ['socks5://proxy.corp', 'socks5://proxy.corp']
    ]) {
      expect(buildConfiguredProxyEnv({ httpProxyUrl: saved }).https_proxy).toBe(expected)
    }
  })

  it('writes a subdomain rule the way curl, git and Python read it', () => {
    expect(
      buildConfiguredProxyEnv({
        httpProxyUrl: 'http://proxy.corp:3128',
        httpProxyBypassRules: 'localhost, *.corp.example, *.app.example:8443, *'
      }).NO_PROXY
    ).toBe('localhost,.corp.example,.app.example:8443,*')
  })
})

describe('getProxyBypassRulesFromEnvironment', () => {
  it('skips blank or delimiter-only NO_PROXY values and falls through to no_proxy', () => {
    expect(
      getProxyBypassRulesFromEnvironment({ NO_PROXY: '   ', no_proxy: 'localhost,127.0.0.1' })
    ).toBe('localhost;127.0.0.1')
    expect(getProxyBypassRulesFromEnvironment({ NO_PROXY: ' , ; ', no_proxy: '.corp.local' })).toBe(
      '.corp.local'
    )
    expect(getProxyBypassRulesFromEnvironment({ NO_PROXY: '   ' })).toBe('')
  })

  it('splits NO_PROXY entries separated by blanks', () => {
    expect(
      getProxyBypassRulesFromEnvironment({ NO_PROXY: 'localhost 127.0.0.1\t.corp.example' })
    ).toBe('localhost;127.0.0.1;.corp.example')
  })
})
