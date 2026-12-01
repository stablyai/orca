import { describe, expect, it } from 'vitest'
import { resolveMiotsuApiRequestUrl } from './miotsu-api-request'

const BASE = 'https://miotsu.example.test/api/integrations/saelix-connect/v1'
const PINS = { 'miotsu.example.test': ['93.184.216.34'] }

describe('miotsu API request path', () => {
  it('joins an operation path under the api.baseUrl path', () => {
    expect(resolveMiotsuApiRequestUrl(BASE, '/issues/i1?limit=50', PINS)).toEqual({
      ok: true,
      url: `${BASE}/issues/i1?limit=50`,
      addresses: ['93.184.216.34']
    })
  })

  it('rejects a dot segment that would leave the base path', () => {
    expect(resolveMiotsuApiRequestUrl(BASE, '/../admin', PINS).ok).toBe(false)
    expect(resolveMiotsuApiRequestUrl(BASE, '/%2e%2e/admin', PINS).ok).toBe(false)
  })

  it('rejects a path that normalizes outside the api.baseUrl path', () => {
    expect(
      resolveMiotsuApiRequestUrl('https://miotsu.example.test/api/v1', '/a/../../admin', PINS).ok
    ).toBe(false)
  })

  it('rejects a fragment, a backslash and a non-absolute operation path', () => {
    expect(resolveMiotsuApiRequestUrl(BASE, '/issues#frag', PINS).ok).toBe(false)
    expect(resolveMiotsuApiRequestUrl(BASE, '/issues\\..\\admin', PINS).ok).toBe(false)
    expect(resolveMiotsuApiRequestUrl(BASE, 'issues', PINS).ok).toBe(false)
  })

  it('requires a discovery-time pin for the API host', () => {
    expect(resolveMiotsuApiRequestUrl(BASE, '/issues', {}).ok).toBe(false)
    expect(
      resolveMiotsuApiRequestUrl(BASE, '/issues', {
        'other.example.test': ['93.184.216.34']
      }).ok
    ).toBe(false)
  })
})
