import { describe, expect, it } from 'vitest'
import {
  buildConfiguredProxyEnv,
  getProxyBypassRulesFromEnvironment,
  getProxyUrlFromEnvironment,
  normalizeProxyCaPath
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

describe('normalizeProxyCaPath', () => {
  it('accepts absolute POSIX, Windows drive, and UNC paths and trims whitespace', () => {
    expect(normalizeProxyCaPath('  /etc/ssl/certs/proxy-ca.pem  ')).toEqual({
      ok: true,
      value: '/etc/ssl/certs/proxy-ca.pem'
    })
    expect(normalizeProxyCaPath('C:\\certs\\proxy-ca.pem')).toEqual({
      ok: true,
      value: 'C:\\certs\\proxy-ca.pem'
    })
    expect(normalizeProxyCaPath('C:/certs/proxy-ca.pem')).toEqual({
      ok: true,
      value: 'C:/certs/proxy-ca.pem'
    })
    expect(normalizeProxyCaPath('\\\\fileserver\\certs\\ca.pem')).toEqual({
      ok: true,
      value: '\\\\fileserver\\certs\\ca.pem'
    })
  })

  it('treats empty or non-string values as unset', () => {
    expect(normalizeProxyCaPath('')).toEqual({ ok: true, value: '' })
    expect(normalizeProxyCaPath('   ')).toEqual({ ok: true, value: '' })
    expect(normalizeProxyCaPath(null)).toEqual({ ok: true, value: '' })
    expect(normalizeProxyCaPath(undefined)).toEqual({ ok: true, value: '' })
    expect(normalizeProxyCaPath(123)).toEqual({ ok: true, value: '' })
  })

  it('rejects relative paths, malformed UNC prefixes, control characters, and overly long paths', () => {
    expect(normalizeProxyCaPath('certs/proxy-ca.pem')).toMatchObject({
      ok: false,
      value: '',
      code: 'notAbsolute'
    })
    expect(normalizeProxyCaPath('\\\\')).toMatchObject({
      ok: false,
      value: '',
      code: 'notAbsolute'
    })
    expect(normalizeProxyCaPath('/etc/ssl/ca.pem\nNODE_TLS_REJECT_UNAUTHORIZED=0')).toMatchObject({
      ok: false,
      value: '',
      code: 'invalidCharacters'
    })
    expect(normalizeProxyCaPath(`/${'a'.repeat(5000)}`)).toMatchObject({
      ok: false,
      value: '',
      code: 'tooLong'
    })
  })
})

describe('buildConfiguredProxyEnv', () => {
  it('exports NODE_EXTRA_CA_CERTS only when both a configured proxy URL and valid CA path exist', () => {
    const withProxy = buildConfiguredProxyEnv({
      httpProxyUrl: 'http://127.0.0.1:8790',
      httpProxyCaPath: '/etc/ssl/certs/proxy-ca.pem'
    })
    expect(withProxy.HTTPS_PROXY).toBe('http://127.0.0.1:8790')
    expect(withProxy.NODE_EXTRA_CA_CERTS).toBe('/etc/ssl/certs/proxy-ca.pem')

    // Without a configured proxy URL, the CA must never leak into child processes.
    expect(buildConfiguredProxyEnv({ httpProxyCaPath: '/etc/ssl/certs/proxy-ca.pem' })).toEqual({})
    expect(
      buildConfiguredProxyEnv({
        httpProxyUrl: 'not-a-proxy',
        httpProxyCaPath: '/etc/ssl/certs/proxy-ca.pem'
      })
    ).toEqual({})

    const withoutCa = buildConfiguredProxyEnv({ httpProxyUrl: 'http://127.0.0.1:8790' })
    expect(withoutCa.NODE_EXTRA_CA_CERTS).toBeUndefined()

    const relativeCa = buildConfiguredProxyEnv({
      httpProxyUrl: 'http://127.0.0.1:8790',
      httpProxyCaPath: 'relative/ca.pem'
    })
    expect(relativeCa.NODE_EXTRA_CA_CERTS).toBeUndefined()
  })
})
