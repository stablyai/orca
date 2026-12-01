import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DISCOVERY_FAILURE_CODES,
  DISCOVERY_FAILURE_RESULTS,
  MAX_DISCOVERY_MANIFEST_BYTES,
  parseDiscoveryManifestJson,
  validateDiscoveryManifest,
  type DiscoveryFailureCode,
  type DiscoveryManifestValidation,
  type DiscoveryManifestValidationOptions,
  type SaelixConnectManifest
} from './discovery-manifest'

const FIXTURE_ROOT = path.join(import.meta.dirname, '__fixtures__')
const MANIFEST_ORIGIN = 'https://miotsu.example.test'
const ORIGIN_OPTIONS: DiscoveryManifestValidationOptions = { manifestOrigin: MANIFEST_ORIGIN }

type FixtureExpectation =
  | { file: string; expect: 'valid' }
  | { file: string; expect: 'invalid'; code: DiscoveryFailureCode; path: string }

const FIXTURES: readonly FixtureExpectation[] = [
  { file: 'valid/discovery-manifest.json', expect: 'valid' },
  { file: 'valid/discovery-manifest-level1.json', expect: 'valid' },
  { file: 'valid/discovery-manifest-mcp.json', expect: 'valid' },
  { file: 'valid/discovery-manifest-mcp-minimal.json', expect: 'valid' },
  { file: 'valid/discovery-manifest-mcp-catalog.json', expect: 'valid' },
  { file: 'valid/discovery-manifest-without-mcp.json', expect: 'valid' },
  {
    file: 'invalid/discovery-manifest-missing-protocol-version.json',
    expect: 'invalid',
    code: 'manifest_missing_member',
    path: '/protocolVersion'
  },
  {
    file: 'invalid/discovery-manifest-http-api.json',
    expect: 'invalid',
    code: 'api_base_url_invalid',
    path: '/api/baseUrl'
  },
  {
    file: 'invalid/discovery-manifest-bad-auth-header.json',
    expect: 'invalid',
    code: 'authentication_unsupported',
    path: '/api/authentication/0/header'
  },
  {
    file: 'invalid/discovery-manifest-secret.json',
    expect: 'invalid',
    code: 'manifest_credential_member',
    path: '/token'
  },
  {
    file: 'invalid/discovery-manifest-unsupported-major.json',
    expect: 'invalid',
    code: 'protocol_incompatible',
    path: '/protocolVersion'
  },
  {
    file: 'invalid/discovery-manifest-missing-core-capability.json',
    expect: 'invalid',
    code: 'capability_core_missing',
    path: '/capabilities'
  },
  {
    file: 'invalid/discovery-manifest-auth-without-revocation.json',
    expect: 'invalid',
    code: 'capability_core_missing',
    path: '/capabilities'
  },
  {
    file: 'invalid/discovery-manifest-default-above-max.json',
    expect: 'invalid',
    code: 'limits_default_above_max',
    path: '/limits/defaultPageSize'
  },
  {
    file: 'invalid/discovery-manifest-dot-project-ref.json',
    expect: 'invalid',
    code: 'identifiers_invalid',
    path: '/identifiers/example/projectRef'
  },
  {
    file: 'invalid/discovery-manifest-wildcard-scope.json',
    expect: 'invalid',
    code: 'authentication_unsupported',
    path: '/api/authentication/0/scopes/0'
  },
  {
    file: 'invalid/discovery-manifest-missing-interfaces.json',
    expect: 'invalid',
    code: 'manifest_missing_member',
    path: '/interfaces'
  }
]

function readFixture(file: string): string {
  return readFileSync(path.join(FIXTURE_ROOT, file), 'utf8')
}

function parseFixture(
  file: string,
  options: DiscoveryManifestValidationOptions = ORIGIN_OPTIONS
): DiscoveryManifestValidation {
  return parseDiscoveryManifestJson(readFixture(file), options)
}

function validManifest(): SaelixConnectManifest {
  const result = parseFixture('valid/discovery-manifest.json')
  if (!result.ok) {
    throw new Error(`valid fixture failed: ${JSON.stringify(result.failures)}`)
  }
  return structuredClone(result.manifest)
}

function validate(
  manifest: SaelixConnectManifest,
  options: DiscoveryManifestValidationOptions = ORIGIN_OPTIONS
): DiscoveryManifestValidation {
  return validateDiscoveryManifest(manifest, options)
}

function firstFailure(result: DiscoveryManifestValidation): {
  code: DiscoveryFailureCode
  path: string
} {
  expect(result.ok).toBe(false)
  if (result.ok) {
    throw new Error('expected validation to fail')
  }
  const first = result.failures[0]
  if (first === undefined) {
    throw new Error('expected at least one failure')
  }
  return first
}

describe('discovery manifest fixtures', () => {
  for (const fixture of FIXTURES) {
    it(`${fixture.expect}s ${fixture.file}`, () => {
      const result = parseFixture(fixture.file)
      if (fixture.expect === 'valid') {
        expect(result.ok).toBe(true)
        return
      }
      expect(firstFailure(result)).toMatchObject({ code: fixture.code, path: fixture.path })
    })
  }

  it('reads the fields a connection needs from a valid fixture', () => {
    const result = parseFixture('valid/discovery-manifest.json')
    if (!result.ok) {
      throw new Error(JSON.stringify(result.failures))
    }
    expect(result.manifest.protocol).toBe('saelix-connect')
    expect(result.manifest.installation.id).toBe('3f2504e0-4f89-41d3-9a0c-0305e82c3301')
    expect(result.manifest.api.authentication?.[0]?.header).toBe('x-api-key')
    expect(result.manifest.capabilities.map((capability) => capability.name)).toContain(
      'tokens.revoke'
    )
  })
})

describe('discovery manifest authentication', () => {
  it('accepts an omitted authentication list as discovery-only', () => {
    const result = parseFixture('valid/discovery-manifest-level1.json')
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.manifest.api.authentication).toBeUndefined()
    }
  })

  it('accepts an empty capability list for a discovery-only instance', () => {
    const result = parseFixture('valid/discovery-manifest-level1.json')
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.manifest.capabilities).toEqual([])
    }
  })

  it('rejects an empty capability list when authentication is advertised', () => {
    const manifest = validManifest()
    manifest.capabilities = []
    expect(firstFailure(validate(manifest))).toMatchObject({
      code: 'capability_core_missing',
      path: '/capabilities'
    })
  })

  it('accepts an empty authentication list without tokens.revoke', () => {
    const manifest = validManifest()
    manifest.api.authentication = []
    manifest.capabilities = manifest.capabilities.filter(
      (capability) => capability.name !== 'tokens.revoke'
    )
    expect(validate(manifest).ok).toBe(true)
  })

  it('requires tokens.revoke when authentication is non-empty', () => {
    const manifest = validManifest()
    manifest.capabilities = manifest.capabilities.filter(
      (capability) => capability.name !== 'tokens.revoke'
    )
    expect(firstFailure(validate(manifest))).toMatchObject({
      code: 'capability_core_missing',
      path: '/capabilities'
    })
  })
})

describe('discovery manifest MCP interface', () => {
  it('accepts the required MCP members without catalog or OAuth metadata', () => {
    const result = parseFixture('valid/discovery-manifest-mcp-minimal.json')
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.manifest.interfaces.mcp).toMatchObject({
        available: true,
        transport: 'streamable-http'
      })
    }
  })

  it('accepts catalog without oauthResourceMetadataUrl', () => {
    const result = parseFixture('valid/discovery-manifest-mcp-catalog.json')
    expect(result.ok).toBe(true)
    if (result.ok) {
      const mcp = result.manifest.interfaces.mcp
      expect(mcp?.available).toBe(true)
      if (mcp?.available) {
        expect(mcp.catalog).toBe(true)
        expect(mcp.oauthResourceMetadataUrl).toBeUndefined()
      }
    }
  })
})

describe('discovery manifest input limits', () => {
  it('rejects malformed JSON without throwing', () => {
    expect(firstFailure(parseDiscoveryManifestJson('{', ORIGIN_OPTIONS))).toMatchObject({
      code: 'manifest_unreadable',
      path: ''
    })
  })

  it('rejects a body over the decoded byte cap', () => {
    const body = `{${' '.repeat(MAX_DISCOVERY_MANIFEST_BYTES)}}`
    expect(firstFailure(parseDiscoveryManifestJson(body, ORIGIN_OPTIONS))).toMatchObject({
      code: 'manifest_too_large'
    })
  })

  it('rejects a non-object document', () => {
    expect(firstFailure(validateDiscoveryManifest([], ORIGIN_OPTIONS))).toMatchObject({
      code: 'manifest_not_object'
    })
  })

  it('rejects a document nested past the JSON depth limit', () => {
    let nested: Record<string, unknown> = { leaf: true }
    for (let depth = 0; depth < 40; depth += 1) {
      nested = { nested }
    }
    expect(firstFailure(validateDiscoveryManifest(nested, ORIGIN_OPTIONS))).toMatchObject({
      code: 'manifest_too_deep'
    })
  })
})

describe('discovery manifest URL and origin rules', () => {
  it('rejects a web base URL on another origin', () => {
    const manifest = validManifest()
    manifest.web.baseUrl = 'https://other.example.test'
    expect(firstFailure(validate(manifest))).toMatchObject({
      code: 'web_origin_mismatch',
      path: '/web/baseUrl'
    })
  })

  it('compares origins after URL normalization, not as strings', () => {
    const manifest = validManifest()
    manifest.web.baseUrl = 'https://miotsu.example.test:443'
    expect(validate(manifest).ok).toBe(true)
  })

  it('allows a cross-origin API base URL for later user confirmation', () => {
    const manifest = validManifest()
    manifest.api.baseUrl = 'https://api.example.test/saelix-connect/v1'
    expect(validate(manifest).ok).toBe(true)
  })

  it('rejects an OpenAPI URL outside the API origin', () => {
    const manifest = validManifest()
    manifest.interfaces.rest.openapiUrl = 'https://openapi.example.test/openapi.json'
    expect(firstFailure(validate(manifest))).toMatchObject({
      code: 'interfaces_rest_openapi_url_invalid',
      path: '/interfaces/rest/openapiUrl'
    })
  })

  it('rejects an MCP URL outside the API origin', () => {
    const manifest = validManifest()
    manifest.interfaces.mcp = {
      available: true,
      url: 'https://mcp.example.test/mcp',
      transport: 'streamable-http'
    }
    expect(firstFailure(validate(manifest))).toMatchObject({
      code: 'interfaces_mcp_origin_mismatch',
      path: '/interfaces/mcp/url'
    })
  })

  it('rejects loopback HTTP unless the user enabled it', () => {
    const manifest = validManifest()
    manifest.api.baseUrl = 'http://127.0.0.1:3000/api/integrations/saelix-connect/v1'
    expect(firstFailure(validate(manifest))).toMatchObject({
      code: 'api_base_url_invalid',
      path: '/api/baseUrl'
    })
  })

  it('accepts an enabled loopback instance on its own origin', () => {
    const manifest = validManifest()
    manifest.api.baseUrl = 'http://127.0.0.1:3000/api/integrations/saelix-connect/v1'
    manifest.web.baseUrl = 'http://127.0.0.1:3000'
    expect(
      validate(manifest, {
        manifestOrigin: 'http://127.0.0.1:3000',
        allowLoopbackHttp: true
      }).ok
    ).toBe(true)
  })

  it('does not treat a loopback hostname as loopback', () => {
    const manifest = validManifest()
    manifest.api.baseUrl = 'http://localhost:3000/api'
    expect(firstFailure(validate(manifest))).toMatchObject({ code: 'api_base_url_invalid' })
  })
})

describe('discovery manifest closed objects and credentials', () => {
  it('ignores an unknown top-level member for additive minor versions', () => {
    const manifest = { ...validManifest(), futureMember: { enabled: true } }
    expect(validateDiscoveryManifest(manifest, ORIGIN_OPTIONS).ok).toBe(true)
  })

  it('rejects an unknown member inside a closed object', () => {
    const manifest = validManifest()
    Object.assign(manifest.api, { retries: 3 })
    expect(firstFailure(validate(manifest))).toMatchObject({
      code: 'manifest_unknown_member',
      path: '/api/retries'
    })
  })

  it('rejects a duplicate capability name', () => {
    const manifest = validManifest()
    const first = manifest.capabilities[0]
    if (first === undefined) {
      throw new Error('fixture has no capabilities')
    }
    manifest.capabilities.push({ ...first })
    expect(firstFailure(validate(manifest))).toMatchObject({
      code: 'capability_duplicate',
      path: '/capabilities/12/name'
    })
  })

  it('rejects Authorization without the Bearer scheme', () => {
    const manifest = validManifest()
    manifest.api.authentication = [{ type: 'api-key', header: 'Authorization' }]
    expect(firstFailure(validate(manifest))).toMatchObject({
      code: 'authentication_unsupported',
      path: '/api/authentication/0/scheme'
    })
  })

  it('accepts but does not record a Bearer scheme on x-api-key', () => {
    const manifest = validManifest()
    manifest.api.authentication = [{ type: 'api-key', header: 'x-api-key', scheme: 'Bearer' }]
    const result = validate(manifest)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.manifest.api.authentication?.[0]?.scheme).toBeUndefined()
    }
  })

  it('rejects a scheme other than Bearer', () => {
    const manifest = validManifest()
    const method = manifest.api.authentication?.[0]
    if (method === undefined) {
      throw new Error('fixture has no authentication method')
    }
    Object.assign(method, { scheme: 'Basic' })
    expect(firstFailure(validate(manifest))).toMatchObject({
      code: 'authentication_unsupported',
      path: '/api/authentication/0/scheme'
    })
  })

  it('rejects a wildcard scope with the scope-pattern message', () => {
    const manifest = validManifest()
    manifest.api.authentication = [
      { type: 'api-key', header: 'x-api-key', scopes: ['projects:read', '*'] }
    ]
    const result = validate(manifest)
    expect(firstFailure(result)).toMatchObject({
      code: 'authentication_unsupported',
      path: '/api/authentication/0/scopes/1'
    })
    if (!result.ok) {
      expect(result.failures[0]?.message).toContain('scope pattern')
    }
  })

  it('fails the re-vendored wildcard fixture with the scope-pattern message', () => {
    const result = parseFixture('invalid/discovery-manifest-wildcard-scope.json')
    expect(firstFailure(result)).toMatchObject({
      code: 'authentication_unsupported',
      path: '/api/authentication/0/scopes/0'
    })
    if (!result.ok) {
      expect(result.failures[0]?.message).toContain('scope pattern')
    }
  })

  it('rejects a scope containing whitespace', () => {
    const manifest = validManifest()
    manifest.api.authentication = [
      { type: 'api-key', header: 'x-api-key', scopes: ['projects read'] }
    ]
    const result = validate(manifest)
    expect(firstFailure(result)).toMatchObject({
      code: 'authentication_unsupported',
      path: '/api/authentication/0/scopes/0'
    })
    if (!result.ok) {
      expect(result.failures[0]?.message).toContain('scope pattern')
    }
  })

  it('rejects a repeated scope', () => {
    const manifest = validManifest()
    manifest.api.authentication = [
      { type: 'api-key', header: 'x-api-key', scopes: ['projects:read', 'projects:read'] }
    ]
    expect(firstFailure(validate(manifest))).toMatchObject({
      code: 'authentication_unsupported',
      path: '/api/authentication/0/scopes'
    })
  })

  it('rejects an unknown authentication member', () => {
    const manifest = validManifest()
    const method = manifest.api.authentication?.[0]
    if (method === undefined) {
      throw new Error('fixture has no authentication method')
    }
    Object.assign(method, { token: 'not-allowed' })
    expect(firstFailure(validate(manifest))).toMatchObject({
      code: 'manifest_unknown_member',
      path: '/api/authentication/0/token'
    })
  })

  it('does not infer a credential from description prose', () => {
    const manifest = validManifest()
    const method = manifest.api.authentication?.[0]
    if (method === undefined) {
      throw new Error('fixture has no authentication method')
    }
    method.description = 'Full-account personal token, legacy wording.'
    expect(validate(manifest).ok).toBe(true)
  })
})

describe('discovery failure codes', () => {
  it('keeps the published code set stable', () => {
    expect([...DISCOVERY_FAILURE_CODES]).toEqual([
      'manifest_not_object',
      'manifest_unreadable',
      'manifest_too_large',
      'manifest_too_deep',
      'manifest_too_many_elements',
      'manifest_too_many_members',
      'manifest_missing_member',
      'manifest_member_invalid',
      'manifest_unknown_member',
      'manifest_credential_member',
      'manifest_origin_invalid',
      'protocol_unsupported',
      'protocol_version_invalid',
      'protocol_incompatible',
      'application_id_invalid',
      'application_name_invalid',
      'application_version_invalid',
      'application_vendor_invalid',
      'identity_invalid',
      'api_base_url_invalid',
      'api_contract_version_invalid',
      'authentication_unsupported',
      'web_base_url_invalid',
      'web_origin_mismatch',
      'interfaces_rest_unavailable',
      'interfaces_rest_openapi_url_invalid',
      'interfaces_mcp_invalid',
      'interfaces_mcp_url_invalid',
      'interfaces_mcp_origin_mismatch',
      'interfaces_mcp_oauth_metadata_url_invalid',
      'profiles_invalid',
      'capabilities_invalid',
      'capability_name_invalid',
      'capability_version_invalid',
      'capability_tier_invalid',
      'capability_description_invalid',
      'capability_duplicate',
      'capability_core_missing',
      'identifiers_invalid',
      'limits_invalid',
      'limits_default_above_max',
      'compatibility_invalid',
      'compatibility_major_unsupported'
    ])
  })

  it('maps every code to a section 11 consumer result', () => {
    for (const code of DISCOVERY_FAILURE_CODES) {
      expect(DISCOVERY_FAILURE_RESULTS[code]).toBeTruthy()
    }
  })
})
