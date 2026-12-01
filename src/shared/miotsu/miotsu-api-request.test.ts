import { describe, expect, it } from 'vitest'
import { resolveMiotsuApiRequestUrl } from './miotsu-api-request'

const BASE = 'https://miotsu.example.test/api/integrations/saelix-connect/v1'

describe('miotsu API request path', () => {
  it('joins an operation path under the api.baseUrl path', () => {
    expect(resolveMiotsuApiRequestUrl(BASE, '/issues/i1?limit=50')).toEqual({
      ok: true,
      url: `${BASE}/issues/i1?limit=50`
    })
  })

  it('rejects a dot segment that would leave the base path', () => {
    expect(resolveMiotsuApiRequestUrl(BASE, '/../admin').ok).toBe(false)
    expect(resolveMiotsuApiRequestUrl(BASE, '/%2e%2e/admin').ok).toBe(false)
  })

  it('rejects a path that normalizes outside the api.baseUrl path', () => {
    expect(
      resolveMiotsuApiRequestUrl('https://miotsu.example.test/api/v1', '/a/../../admin').ok
    ).toBe(false)
  })

  it('rejects a fragment, a backslash and a non-absolute operation path', () => {
    expect(resolveMiotsuApiRequestUrl(BASE, '/issues#frag').ok).toBe(false)
    expect(resolveMiotsuApiRequestUrl(BASE, '/issues\\..\\admin').ok).toBe(false)
    expect(resolveMiotsuApiRequestUrl(BASE, 'issues').ok).toBe(false)
  })
})
