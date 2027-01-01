import { describe, expect, it } from 'vitest'
import {
  normalizeProjectProxySettings,
  preferProjectProxy,
  projectProxyEnv,
  projectProxyToNetworkSettings
} from './project-proxy'

describe('normalizeProjectProxySettings', () => {
  it('treats an empty URL as no override and drops bypass rules', () => {
    expect(
      normalizeProjectProxySettings({ httpProxyUrl: '  ', httpProxyBypassRules: 'localhost' })
    ).toEqual({
      ok: true,
      settings: { httpProxyUrl: '', httpProxyBypassRules: '' },
      configured: false
    })
  })

  it('accepts the same URL schemes as the global proxy and normalizes bypass rules', () => {
    for (const url of [
      'http://proxy.example.com:8080',
      'https://proxy.example.com:8443',
      'socks://proxy.example.com:1080',
      'socks4://proxy.example.com:1080',
      'socks5://proxy.example.com:1080'
    ]) {
      const result = normalizeProjectProxySettings({ httpProxyUrl: ` ${url} ` })
      expect(result).toMatchObject({ ok: true, configured: true })
      if (result.ok) {
        expect(result.settings.httpProxyUrl).toBe(url)
      }
    }
    expect(
      normalizeProjectProxySettings({
        httpProxyUrl: 'http://proxy.example.com:8080',
        httpProxyBypassRules: ' localhost,\n*.internal ; 10.0.0.0/8 '
      })
    ).toEqual({
      ok: true,
      configured: true,
      settings: {
        httpProxyUrl: 'http://proxy.example.com:8080',
        httpProxyBypassRules: 'localhost;*.internal;10.0.0.0/8'
      }
    })
  })

  it('rejects invalid URLs with the global proxy failure codes', () => {
    expect(
      normalizeProjectProxySettings({ httpProxyUrl: 'ftp://proxy.example.com' })
    ).toMatchObject({ ok: false, code: 'unsupportedProtocol' })
    expect(normalizeProjectProxySettings({ httpProxyUrl: 'not a url' })).toMatchObject({
      ok: false,
      code: 'invalid'
    })
    expect(normalizeProjectProxySettings({ httpProxyUrl: 'http://' })).toMatchObject({
      ok: false,
      code: 'invalid'
    })
  })
})

describe('projectProxyEnv', () => {
  it('returns no variables when the project inherits the global proxy', () => {
    expect(projectProxyEnv(null)).toEqual({})
    expect(projectProxyEnv({ httpProxyUrl: '', httpProxyBypassRules: 'localhost' })).toEqual({})
  })

  it('builds the child-process proxy environment for the project proxy', () => {
    const env = projectProxyEnv({
      httpProxyUrl: 'socks5://proxy.example.com:1080',
      httpProxyBypassRules: 'localhost;*.internal'
    })
    expect(env.HTTP_PROXY).toBe('socks5://proxy.example.com:1080')
    expect(env.https_proxy).toBe('socks5://proxy.example.com:1080')
    expect(env.NO_PROXY).toBe('localhost,.internal')
    expect(env.no_proxy).toBe('localhost,.internal')
  })

  it('fails loudly instead of falling back when a saved URL is invalid', () => {
    expect(() =>
      projectProxyEnv({ httpProxyUrl: 'ftp://proxy.example.com', httpProxyBypassRules: '' })
    ).toThrow(/Project proxy:/)
  })
})

describe('preferProjectProxy', () => {
  const global = { httpProxyUrl: 'http://global.example.com:8080', httpProxyBypassRules: '' }

  it('prefers the project proxy over the global proxy', () => {
    expect(
      preferProjectProxy(
        { httpProxyUrl: 'http://project.example.com:3128', httpProxyBypassRules: 'localhost' },
        global
      )
    ).toEqual({
      httpProxyUrl: 'http://project.example.com:3128',
      httpProxyBypassRules: 'localhost'
    })
  })

  it('inherits the global proxy when the project has none', () => {
    expect(preferProjectProxy(null, global)).toEqual(global)
    expect(preferProjectProxy({ httpProxyUrl: '', httpProxyBypassRules: '' }, global)).toEqual(
      global
    )
    expect(preferProjectProxy(null, null)).toBeUndefined()
  })

  it('maps to network settings only when a URL is set', () => {
    expect(projectProxyToNetworkSettings(null)).toBeNull()
    expect(
      projectProxyToNetworkSettings({ httpProxyUrl: '  ', httpProxyBypassRules: 'x' })
    ).toBeNull()
  })
})
