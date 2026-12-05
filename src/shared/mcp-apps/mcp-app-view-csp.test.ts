import { describe, expect, it } from 'vitest'
import { admitMcpAppViewCsp, admitMcpAppViewOrigin, buildMcpAppViewCsp } from './mcp-app-view-csp'

describe('MCP App view content policy', () => {
  it('admits only https and wss origins that are names outside this machine and network', () => {
    const declared = [
      'https://api.example.com',
      'https://api.example.com/',
      'wss://live.example.com:8443',
      'https://*.example.com',
      'https://cdn.example.com/lib/',
      'http://example.com',
      'ws://example.com',
      'data:',
      '*',
      'https://localhost',
      'https://app.localhost',
      'https://127.0.0.1',
      'https://2130706433',
      'https://10.0.0.5',
      'https://192.168.1.1',
      'https://[::1]',
      'https://printer.local',
      'https://db.internal',
      'https://intranet',
      'https://user:secret@example.com',
      'https://*.*.example.com',
      'https://example.com https://evil.example',
      "https://example.com'unsafe-eval'",
      'https://example.com;script-src *',
      'https://example.com"',
      42,
      null
    ]
    expect(declared.map(admitMcpAppViewOrigin).filter((source) => source !== null)).toEqual([
      'https://api.example.com',
      'https://api.example.com',
      'wss://live.example.com:8443',
      'https://*.example.com',
      'https://cdn.example.com/lib/'
    ])
  })

  it('gives a resource that declares nothing no network at all', () => {
    const policy = buildMcpAppViewCsp(admitMcpAppViewCsp(undefined))
    expect(policy).toContain("connect-src 'none'")
    expect(policy).not.toMatch(/https?:|wss?:/)
  })

  it('never admits a nested frame or a base URI, whatever the resource declares', () => {
    const admitted = admitMcpAppViewCsp({
      connectDomains: ['https://api.example.com'],
      resourceDomains: ['https://cdn.example.com'],
      frameDomains: ['https://frames.example.com'],
      baseUriDomains: ['https://base.example.com']
    })
    const policy = buildMcpAppViewCsp(admitted)
    expect(admitted).toEqual({
      connectDomains: ['https://api.example.com'],
      resourceDomains: ['https://cdn.example.com']
    })
    expect(policy).toContain('connect-src https://api.example.com;')
    expect(policy).toContain("frame-src 'none'")
    expect(policy).toContain("base-uri 'none'")
    expect(policy).not.toContain('frames.example.com')
    expect(policy).not.toContain('base.example.com')
    // The connect list never leaks into what may be loaded, nor the other way round.
    expect(policy).toMatch(/script-src [^;]*https:\/\/cdn\.example\.com/)
    expect(policy).not.toMatch(/script-src [^;]*api\.example\.com/)
    expect(policy).not.toMatch(/connect-src [^;]*cdn\.example\.com/)
  })

  it('refuses a local name written with a trailing dot, and a source the parser decodes into a quote', () => {
    for (const entry of [
      'https://localhost.',
      'https://printer.local.',
      'https://router.lan..',
      'https://example.com/%22x',
      'https://example.com%22'
    ]) {
      expect(admitMcpAppViewOrigin(entry), entry).toBeNull()
    }
    expect(admitMcpAppViewOrigin('https://api.example.com')).toBe('https://api.example.com')
  })
})
