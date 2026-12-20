import { describe, expect, it } from 'vitest'
import {
  chromiumBypassRulesToExactTargets,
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
  it('keeps only the rules NO_PROXY matches without widening', () => {
    expect(
      chromiumBypassRulesToNoProxyEntries(
        '*.internal;10.0.0.0/8,[fd00::]/8,corp.example,corp.example:80,https://direct.example,https://a=b,http://*;*.internal:8443,.internal:8443;[::1];<local>;<-loopback>'
      )
    ).toEqual(['.internal', '10.0.0.0/8', 'fd00::/8', 'corp.example', '::1'])
  })

  it('returns no entries for an empty list', () => {
    expect(chromiumBypassRulesToNoProxyEntries('')).toEqual([])
    expect(chromiumBypassRulesToNoProxyEntries(undefined)).toEqual([])
  })
})

describe('chromiumBypassRulesToExactTargets', () => {
  it('returns host, port and scheme rules NO_PROXY cannot match exactly', () => {
    expect(
      chromiumBypassRulesToExactTargets(
        'corp.example;corp.example:80;https://api.example;http://10.1.2.3;https://a=b;https://[2001:0db8:0:0:0:0:0:1]:8443;[::1]:8443;*.internal;*.internal:8443;.internal:8443'
      )
    ).toEqual([
      { scheme: null, host: 'corp.example', port: '80' },
      { scheme: 'https', host: 'api.example', port: null },
      { scheme: 'http', host: '10.1.2.3', port: null },
      { scheme: 'https', host: '[2001:0db8:0:0:0:0:0:1]', port: '8443' },
      { scheme: null, host: '[::1]', port: '8443' }
    ])
  })
})
