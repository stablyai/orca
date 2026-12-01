import {
  MAX_DISCOVERY_MANIFEST_BYTES,
  addFailure,
  type DiscoveryManifestValidation,
  type DiscoveryManifestValidationOptions,
  type DiscoveryValidationContext
} from './discovery-manifest-failures'
import { readApi } from './discovery-manifest-api'
import { readCapabilities, readProfiles } from './discovery-manifest-capabilities'
import { readCompatibility } from './discovery-manifest-compatibility'
import { readIdentifiers } from './discovery-manifest-identifiers'
import { readInterfaces } from './discovery-manifest-interfaces'
import { readLimits } from './discovery-manifest-limits'
import {
  readApplication,
  readInstallation,
  readProtocolVersion
} from './discovery-manifest-protocol'
import { readWeb } from './discovery-manifest-web'
import type { SaelixConnectManifest } from './discovery-manifest-types'
import { parseDiscoveryUrl } from './discovery-url'
import { isJsonObject, jsonSizeViolation } from './discovery-json-value'

const CREDENTIAL_MEMBERS = ['token', 'accessToken', 'secret', 'password', 'clientSecret'] as const
// `02-discovery.md` section 6 lists `interfaces.rest` as a required manifest member.
const INTERFACES_REQUIRED = true

/**
 * Validates a parsed manifest against Saelix Connect v1 in the order
 * `02-discovery.md` section 5 defines. It never throws and never touches the network.
 * All failures are collected in rule order; `failures[0]` is the result a consumer reports.
 */
export function validateDiscoveryManifest(
  value: unknown,
  options: DiscoveryManifestValidationOptions
): DiscoveryManifestValidation {
  const context: DiscoveryValidationContext = {
    failures: [],
    manifestOrigin: '',
    allowLoopbackHttp: options.allowLoopbackHttp ?? false
  }
  const origin = parseDiscoveryUrl(options.manifestOrigin, {
    allowLoopbackHttp: context.allowLoopbackHttp,
    allowQueryAndFragment: true
  })
  if (!origin.ok) {
    addFailure(context, 'manifest_origin_invalid', '', origin.reason)
    return failed(context)
  }
  context.manifestOrigin = origin.url.origin
  if (!isJsonObject(value)) {
    addFailure(context, 'manifest_not_object', '', 'must be a JSON object')
    return failed(context)
  }
  const sizeViolation = jsonSizeViolation(value)
  if (sizeViolation !== null) {
    addFailure(context, sizeViolation, '', 'exceeds the manifest size limits')
    return failed(context)
  }
  for (const member of CREDENTIAL_MEMBERS) {
    if (Object.hasOwn(value, member)) {
      addFailure(
        context,
        'manifest_credential_member',
        `/${member}`,
        'a public manifest must not carry a credential'
      )
    }
  }
  const protocolVersion = readProtocolVersion(value, context)
  if (protocolVersion === undefined) {
    return failed(context)
  }
  const application = readApplication(value, context)
  const installation = readInstallation(value, context)
  const api = readApi(value, context)
  const web = readWeb(value, context)
  const interfaces = readInterfaces(value, api?.origin ?? '', context, INTERFACES_REQUIRED)
  const profiles = readProfiles(value, context)
  const planningProfilePresent = profiles?.some((profile) => profile.id === 'planning') ?? false
  const authenticationPresent = (api?.api.authentication?.length ?? 0) > 0
  const capabilities = readCapabilities(
    value,
    context,
    planningProfilePresent,
    authenticationPresent
  )
  const limits = readLimits(value, context)
  const compatibility = readCompatibility(value, context)
  const identifiers = readIdentifiers(value, context, planningProfilePresent)
  if (
    context.failures.length > 0 ||
    application === undefined ||
    installation === undefined ||
    api === undefined ||
    web === undefined ||
    interfaces === undefined ||
    capabilities === undefined ||
    limits === undefined ||
    compatibility === undefined
  ) {
    return failed(context)
  }
  const manifest: SaelixConnectManifest = {
    protocol: 'saelix-connect',
    protocolVersion,
    application,
    installation,
    api: api.api,
    web,
    interfaces,
    capabilities,
    limits,
    compatibility
  }
  if (profiles !== undefined) {
    manifest.profiles = profiles
  }
  if (identifiers !== undefined) {
    manifest.identifiers = identifiers
  }
  return { ok: true, manifest }
}

/** Parses a decoded response body, including the byte cap `02-discovery.md` section 4 sets. */
export function parseDiscoveryManifestJson(
  text: string,
  options: DiscoveryManifestValidationOptions
): DiscoveryManifestValidation {
  if (new TextEncoder().encode(text).byteLength > MAX_DISCOVERY_MANIFEST_BYTES) {
    return {
      ok: false,
      failures: [
        {
          code: 'manifest_too_large',
          path: '',
          message: `must be at most ${MAX_DISCOVERY_MANIFEST_BYTES} bytes`
        }
      ]
    }
  }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return {
      ok: false,
      failures: [{ code: 'manifest_unreadable', path: '', message: 'must be valid JSON' }]
    }
  }
  return validateDiscoveryManifest(value, options)
}

function failed(context: DiscoveryValidationContext): DiscoveryManifestValidation {
  return { ok: false, failures: context.failures }
}

export {
  DISCOVERY_FAILURE_CODES,
  DISCOVERY_FAILURE_RESULTS,
  MAX_DISCOVERY_MANIFEST_BYTES,
  type DiscoveryFailure,
  type DiscoveryFailureCode,
  type DiscoveryFailureResult,
  type DiscoveryManifestValidation,
  type DiscoveryManifestValidationOptions
} from './discovery-manifest-failures'
export type {
  SaelixConnectApi,
  SaelixConnectApplication,
  SaelixConnectAuthenticationHeader,
  SaelixConnectAuthenticationMethod,
  SaelixConnectCapability,
  SaelixConnectCompatibility,
  SaelixConnectIdentifierExample,
  SaelixConnectIdentifiers,
  SaelixConnectInstallation,
  SaelixConnectInterfaces,
  SaelixConnectLimits,
  SaelixConnectManifest,
  SaelixConnectMcpInterface,
  SaelixConnectProfile,
  SaelixConnectRestInterface,
  SaelixConnectWeb
} from './discovery-manifest-types'
