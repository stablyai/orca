import type { SaelixConnectManifest } from './discovery-manifest-types'

/**
 * One code per discovery rule. Codes are part of the consumer contract: rename a
 * code only with a protocol-major change, because stored failures and user-facing
 * diagnostics depend on them.
 */
export const DISCOVERY_FAILURE_CODES = [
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
] as const

export type DiscoveryFailureCode = (typeof DISCOVERY_FAILURE_CODES)[number]

/** The consumer result named by `02-discovery.md` section 11 for a failure code. */
export type DiscoveryFailureResult =
  | 'manifest_malformed'
  | 'manifest_too_large'
  | 'manifest_invalid'
  | 'protocol_incompatible'
  | 'identity_invalid'
  | 'authentication_unsupported'
  | 'url_origin_rejected'

export const DISCOVERY_FAILURE_RESULTS: Readonly<
  Record<DiscoveryFailureCode, DiscoveryFailureResult>
> = {
  manifest_not_object: 'manifest_invalid',
  manifest_unreadable: 'manifest_malformed',
  manifest_too_large: 'manifest_too_large',
  manifest_too_deep: 'manifest_invalid',
  manifest_too_many_elements: 'manifest_invalid',
  manifest_too_many_members: 'manifest_invalid',
  manifest_missing_member: 'manifest_invalid',
  manifest_member_invalid: 'manifest_invalid',
  manifest_unknown_member: 'manifest_invalid',
  manifest_credential_member: 'manifest_invalid',
  manifest_origin_invalid: 'manifest_invalid',
  protocol_unsupported: 'manifest_invalid',
  protocol_version_invalid: 'manifest_invalid',
  protocol_incompatible: 'protocol_incompatible',
  application_id_invalid: 'manifest_invalid',
  application_name_invalid: 'manifest_invalid',
  application_version_invalid: 'manifest_invalid',
  application_vendor_invalid: 'manifest_invalid',
  identity_invalid: 'identity_invalid',
  api_base_url_invalid: 'manifest_invalid',
  api_contract_version_invalid: 'manifest_invalid',
  authentication_unsupported: 'authentication_unsupported',
  web_base_url_invalid: 'manifest_invalid',
  web_origin_mismatch: 'manifest_invalid',
  interfaces_rest_unavailable: 'manifest_invalid',
  interfaces_rest_openapi_url_invalid: 'manifest_invalid',
  interfaces_mcp_invalid: 'manifest_invalid',
  interfaces_mcp_url_invalid: 'manifest_invalid',
  interfaces_mcp_origin_mismatch: 'url_origin_rejected',
  interfaces_mcp_oauth_metadata_url_invalid: 'url_origin_rejected',
  profiles_invalid: 'manifest_invalid',
  capabilities_invalid: 'manifest_invalid',
  capability_name_invalid: 'manifest_invalid',
  capability_version_invalid: 'manifest_invalid',
  capability_tier_invalid: 'manifest_invalid',
  capability_description_invalid: 'manifest_invalid',
  capability_duplicate: 'manifest_invalid',
  capability_core_missing: 'manifest_invalid',
  identifiers_invalid: 'manifest_invalid',
  limits_invalid: 'manifest_invalid',
  limits_default_above_max: 'manifest_invalid',
  compatibility_invalid: 'manifest_invalid',
  compatibility_major_unsupported: 'protocol_incompatible'
}

export type DiscoveryFailure = {
  code: DiscoveryFailureCode
  /** JSON Pointer to the failing member, or '' for the whole document. */
  path: string
  message: string
}

export type DiscoveryManifestValidation =
  | { ok: true; manifest: SaelixConnectManifest }
  | { ok: false; failures: DiscoveryFailure[] }

export type DiscoveryValidationContext = {
  failures: DiscoveryFailure[]
  /** Origin of the response that served the manifest, after redirects. */
  manifestOrigin: string
  allowLoopbackHttp: boolean
}

export type DiscoveryManifestValidationOptions = {
  /** Origin of the URL the manifest was fetched from (after redirects). */
  manifestOrigin: string
  /** Set only when the user enabled HTTP for this loopback development instance. */
  allowLoopbackHttp?: boolean
}

export const MAX_DISCOVERY_MANIFEST_BYTES = 256 * 1024

export function manifestPath(parentPath: string, member: string): string {
  return `${parentPath}/${member}`
}

export function addFailure(
  context: DiscoveryValidationContext,
  code: DiscoveryFailureCode,
  path: string,
  message: string
): void {
  context.failures.push({ code, path, message })
}
