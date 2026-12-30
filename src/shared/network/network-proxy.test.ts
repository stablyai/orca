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

it('adds only missing Node loopback literals covered by configured bypass rules', () => {
  for (const [httpProxyBypassRules, expected] of [
    ['localhost;127.0.0.0/8;::1', 'localhost,127.0.0.0/8,::1,127.0.0.1,[::1]'],
    ['127.0.0.0/31', '127.0.0.0/31,127.0.0.1'],
    ['::1/128', '::1/128,[::1]'],
    ['127.0.0.0/8;127.0.0.1;::1;[::1]', '127.0.0.0/8,127.0.0.1,::1,[::1]'],
    ['127.0.0.0/8;<-loopback>;::1', '127.0.0.0/8,<-loopback>,::1'],
    ['10.0.0.0/8;127.0.0.2/31', '10.0.0.0/8,127.0.0.2/31']
  ]) {
    const env = buildConfiguredProxyEnv({ httpProxyUrl: 'http://proxy:3128', httpProxyBypassRules })
    expect(env).toMatchObject({ NO_PROXY: expected, no_proxy: expected })
  }
})
