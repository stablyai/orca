import {
  addFailure,
  manifestPath,
  type DiscoveryFailureCode,
  type DiscoveryValidationContext
} from './discovery-manifest-failures'
import {
  readObject,
  readOptionalArray,
  readOptionalString,
  readString,
  rejectUnknownMembers
} from './discovery-manifest-readers'
import type {
  SaelixConnectApi,
  SaelixConnectAuthenticationHeader,
  SaelixConnectAuthenticationMethod
} from './discovery-manifest-types'
import { parseDiscoveryUrl } from './discovery-url'
import { isJsonObject, type JsonObject } from './discovery-json-value'

const API_MEMBERS = ['baseUrl', 'contractVersion', 'authentication'] as const
const AUTH_METHOD_MEMBERS = ['type', 'header', 'scheme', 'scopes', 'description'] as const
const AUTH_UNSUPPORTED: DiscoveryFailureCode = 'authentication_unsupported'
const AUTH_SCOPE_FORBIDDEN = /[\s*]/

export type ReadApiResult = {
  api: SaelixConnectApi
  origin: string
}

export function readApi(
  root: JsonObject,
  context: DiscoveryValidationContext
): ReadApiResult | undefined {
  const api = readObject(
    root,
    'api',
    '',
    { missing: 'manifest_missing_member', invalid: 'manifest_member_invalid' },
    context
  )
  if (api === undefined) {
    return undefined
  }
  rejectUnknownMembers(api, API_MEMBERS, '/api', context)
  const baseUrl = readString(api, 'baseUrl', '/api', { invalid: 'api_base_url_invalid' }, context)
  let origin: string | undefined
  if (baseUrl !== undefined) {
    const parsed = parseDiscoveryUrl(baseUrl, {
      allowLoopbackHttp: context.allowLoopbackHttp,
      rejectTrailingSlash: true
    })
    if (parsed.ok) {
      origin = parsed.url.origin
    } else {
      addFailure(context, 'api_base_url_invalid', '/api/baseUrl', parsed.reason)
    }
  }
  const contractVersion = readString(
    api,
    'contractVersion',
    '/api',
    { invalid: 'api_contract_version_invalid' },
    context
  )
  if (contractVersion !== undefined && contractVersion !== '1') {
    addFailure(context, 'api_contract_version_invalid', '/api/contractVersion', 'must be "1"')
  }
  const authentication = readOptionalArray(
    api,
    'authentication',
    '/api',
    { invalid: AUTH_UNSUPPORTED },
    context,
    (value, path) => readAuthenticationMethod(value, path, context)
  )
  if (baseUrl === undefined || origin === undefined || contractVersion !== '1') {
    return undefined
  }
  const parsedApi: SaelixConnectApi = { baseUrl, contractVersion: '1' }
  if (authentication !== undefined) {
    parsedApi.authentication = authentication
  }
  return { api: parsedApi, origin }
}

function isAllowedAuthHeader(value: string): value is SaelixConnectAuthenticationHeader {
  return value === 'x-api-key' || value === 'Authorization'
}

function readAuthenticationMethod(
  value: unknown,
  path: string,
  context: DiscoveryValidationContext
): SaelixConnectAuthenticationMethod | undefined {
  if (!isJsonObject(value)) {
    addFailure(context, AUTH_UNSUPPORTED, path, 'must be an object')
    return undefined
  }
  rejectUnknownMembers(value, AUTH_METHOD_MEMBERS, path, context)
  const type = readString(value, 'type', path, { invalid: AUTH_UNSUPPORTED }, context)
  if (type !== 'api-key') {
    if (type !== undefined) {
      addFailure(context, AUTH_UNSUPPORTED, manifestPath(path, 'type'), 'must be "api-key"')
    }
    return undefined
  }
  const header = readString(value, 'header', path, { invalid: AUTH_UNSUPPORTED }, context)
  if (header === undefined) {
    return undefined
  }
  if (!isAllowedAuthHeader(header)) {
    addFailure(
      context,
      AUTH_UNSUPPORTED,
      manifestPath(path, 'header'),
      'must be x-api-key or Authorization'
    )
    return undefined
  }
  const scheme = readOptionalString(value, 'scheme', path, { invalid: AUTH_UNSUPPORTED }, context)
  if (scheme !== undefined && scheme !== 'Bearer') {
    addFailure(context, AUTH_UNSUPPORTED, manifestPath(path, 'scheme'), 'must be "Bearer"')
    return undefined
  }
  if (header === 'Authorization' && scheme !== 'Bearer') {
    addFailure(
      context,
      AUTH_UNSUPPORTED,
      manifestPath(path, 'scheme'),
      'Authorization requires the Bearer scheme'
    )
    return undefined
  }
  const scopes = readOptionalArray(
    value,
    'scopes',
    path,
    { invalid: AUTH_UNSUPPORTED },
    context,
    (value, path) => readScope(value, path, context)
  )
  if (scopes !== undefined && new Set(scopes).size !== scopes.length) {
    addFailure(context, AUTH_UNSUPPORTED, manifestPath(path, 'scopes'), 'must not repeat a scope')
    return undefined
  }
  const description = readOptionalString(
    value,
    'description',
    path,
    { invalid: AUTH_UNSUPPORTED },
    context,
    { minLength: 1, maxLength: 500 }
  )
  const parsed: SaelixConnectAuthenticationMethod = { type: 'api-key', header }
  if (header === 'Authorization') {
    parsed.scheme = 'Bearer'
  }
  if (scopes !== undefined) {
    parsed.scopes = scopes
  }
  if (description !== undefined) {
    parsed.description = description
  }
  return parsed
}

function readScope(
  value: unknown,
  path: string,
  context: DiscoveryValidationContext
): string | undefined {
  if (typeof value !== 'string' || value.length < 1 || value.length > 100) {
    addFailure(context, AUTH_UNSUPPORTED, path, 'must be a non-empty scope string')
    return undefined
  }
  if (AUTH_SCOPE_FORBIDDEN.test(value)) {
    addFailure(
      context,
      AUTH_UNSUPPORTED,
      path,
      'must match the scope pattern: no whitespace and no "*"'
    )
    return undefined
  }
  return value
}
