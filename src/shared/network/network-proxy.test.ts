import { describe, expect, it } from 'vitest'
import {
  chromiumBypassRulesToNoProxyEntries,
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

  it('keeps a value that already has a scheme without a second http:// prefix', () => {
    expect(getProxyUrlFromEnvironment({ http_proxy: 'http:/proxy.corp:3128' })).toEqual({
      ok: true,
      value: 'http://proxy.corp:3128'
    })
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

describe('chromiumBypassRulesToNoProxyEntries', () => {
  it('rewrites the rule forms NO_PROXY matches differently', () => {
    expect(
      chromiumBypassRulesToNoProxyEntries(
        '*.internal;10.0.0.0/8,https://direct.example:8443;[::1];<local>;<-loopback>'
      )
    ).toEqual(['.internal', '10.0.0.0/8', 'direct.example:8443', '::1'])
  })

  it('returns no entries for an empty list', () => {
    expect(chromiumBypassRulesToNoProxyEntries('')).toEqual([])
    expect(chromiumBypassRulesToNoProxyEntries(undefined)).toEqual([])
  })
})
