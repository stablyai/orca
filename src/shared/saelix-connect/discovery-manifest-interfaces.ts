import {
  addFailure,
  manifestPath,
  type DiscoveryValidationContext
} from './discovery-manifest-failures'
import {
  readBoolean,
  readObject,
  readOptionalBoolean,
  readOptionalObject,
  readOptionalString,
  readString,
  readTrue,
  rejectUnknownMembers
} from './discovery-manifest-readers'
import type {
  SaelixConnectInterfaces,
  SaelixConnectMcpInterface,
  SaelixConnectRestInterface
} from './discovery-manifest-types'
import { parseDiscoveryUrl } from './discovery-url'
import type { JsonObject } from './discovery-json-value'

const INTERFACE_MEMBERS = ['rest', 'mcp'] as const
const REST_MEMBERS = ['available', 'openapiUrl'] as const
const MCP_MEMBERS = [
  'available',
  'url',
  'transport',
  'catalog',
  'oauthResourceMetadataUrl'
] as const
const MCP_ONLY_WHEN_AVAILABLE = ['url', 'transport', 'catalog', 'oauthResourceMetadataUrl'] as const

export function readInterfaces(
  root: JsonObject,
  apiOrigin: string,
  context: DiscoveryValidationContext,
  required: boolean
): SaelixConnectInterfaces | undefined {
  const interfaces = required
    ? readObject(
        root,
        'interfaces',
        '',
        { missing: 'manifest_missing_member', invalid: 'manifest_member_invalid' },
        context
      )
    : readOptionalObject(root, 'interfaces', '', { invalid: 'manifest_member_invalid' }, context)
  if (interfaces === undefined) {
    return undefined
  }
  rejectUnknownMembers(interfaces, INTERFACE_MEMBERS, '/interfaces', context)
  const rest = readRestInterface(interfaces, apiOrigin, context)
  const mcp = readMcpInterface(interfaces, apiOrigin, context)
  if (rest === undefined) {
    return undefined
  }
  return mcp === undefined ? { rest } : { rest, mcp }
}

function readRestInterface(
  interfaces: JsonObject,
  apiOrigin: string,
  context: DiscoveryValidationContext
): SaelixConnectRestInterface | undefined {
  const rest = readObject(
    interfaces,
    'rest',
    '/interfaces',
    { invalid: 'interfaces_rest_unavailable' },
    context
  )
  if (rest === undefined) {
    return undefined
  }
  rejectUnknownMembers(rest, REST_MEMBERS, '/interfaces/rest', context)
  if (
    readTrue(
      rest,
      'available',
      '/interfaces/rest',
      { invalid: 'interfaces_rest_unavailable' },
      context
    ) === undefined
  ) {
    return undefined
  }
  if (!Object.hasOwn(rest, 'openapiUrl')) {
    return { available: true }
  }
  const value = rest.openapiUrl
  if (value === null) {
    return { available: true, openapiUrl: null }
  }
  if (typeof value !== 'string') {
    addFailure(
      context,
      'interfaces_rest_openapi_url_invalid',
      '/interfaces/rest/openapiUrl',
      'must be null or an HTTPS URL'
    )
    return undefined
  }
  if (
    !isApiOriginUrl(
      value,
      apiOrigin,
      context,
      'interfaces_rest_openapi_url_invalid',
      '/interfaces/rest/openapiUrl'
    )
  ) {
    return undefined
  }
  return { available: true, openapiUrl: value }
}

function readMcpInterface(
  interfaces: JsonObject,
  apiOrigin: string,
  context: DiscoveryValidationContext
): SaelixConnectMcpInterface | undefined {
  const mcp = readOptionalObject(
    interfaces,
    'mcp',
    '/interfaces',
    { invalid: 'interfaces_mcp_invalid' },
    context
  )
  if (mcp === undefined) {
    return undefined
  }
  rejectUnknownMembers(mcp, MCP_MEMBERS, '/interfaces/mcp', context)
  const available = readBoolean(
    mcp,
    'available',
    '/interfaces/mcp',
    { invalid: 'interfaces_mcp_invalid' },
    context
  )
  if (available === undefined) {
    return undefined
  }
  if (!available) {
    for (const member of MCP_ONLY_WHEN_AVAILABLE) {
      if (Object.hasOwn(mcp, member)) {
        addFailure(
          context,
          'interfaces_mcp_invalid',
          manifestPath('/interfaces/mcp', member),
          'is only present when MCP is available'
        )
      }
    }
    return { available: false }
  }
  const url = readString(
    mcp,
    'url',
    '/interfaces/mcp',
    { invalid: 'interfaces_mcp_url_invalid' },
    context
  )
  const urlValid =
    url !== undefined &&
    isApiOriginUrl(url, apiOrigin, context, 'interfaces_mcp_url_invalid', '/interfaces/mcp/url')
  const transport = readString(
    mcp,
    'transport',
    '/interfaces/mcp',
    { invalid: 'interfaces_mcp_invalid' },
    context
  )
  if (transport !== undefined && transport !== 'streamable-http') {
    addFailure(
      context,
      'interfaces_mcp_invalid',
      '/interfaces/mcp/transport',
      'must be "streamable-http"'
    )
  }
  const catalog = readOptionalBoolean(
    mcp,
    'catalog',
    '/interfaces/mcp',
    { invalid: 'interfaces_mcp_invalid' },
    context
  )
  const oauth = readOptionalString(
    mcp,
    'oauthResourceMetadataUrl',
    '/interfaces/mcp',
    { invalid: 'interfaces_mcp_oauth_metadata_url_invalid' },
    context
  )
  const oauthValid =
    oauth === undefined ||
    isApiOriginUrl(
      oauth,
      apiOrigin,
      context,
      'interfaces_mcp_oauth_metadata_url_invalid',
      '/interfaces/mcp/oauthResourceMetadataUrl'
    )
  if (url === undefined || !urlValid || transport !== 'streamable-http' || !oauthValid) {
    return undefined
  }
  const parsed: SaelixConnectMcpInterface = {
    available: true,
    url,
    transport: 'streamable-http'
  }
  if (catalog !== undefined) {
    parsed.catalog = catalog
  }
  if (oauth !== undefined) {
    parsed.oauthResourceMetadataUrl = oauth
  }
  return parsed
}

function isApiOriginUrl(
  value: string,
  apiOrigin: string,
  context: DiscoveryValidationContext,
  code:
    | 'interfaces_rest_openapi_url_invalid'
    | 'interfaces_mcp_url_invalid'
    | 'interfaces_mcp_oauth_metadata_url_invalid',
  path: string
): boolean {
  const parsed = parseDiscoveryUrl(value, {
    allowLoopbackHttp: false,
    allowQueryAndFragment: true
  })
  if (!parsed.ok) {
    addFailure(context, code, path, parsed.reason)
    return false
  }
  if (parsed.url.origin !== apiOrigin) {
    addFailure(
      context,
      code === 'interfaces_mcp_url_invalid' ? 'interfaces_mcp_origin_mismatch' : code,
      path,
      'must have the same origin as api.baseUrl'
    )
    return false
  }
  return true
}
