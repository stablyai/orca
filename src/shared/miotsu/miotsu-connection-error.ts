/** Consumer-side discovery outcomes; `02-discovery.md` section 11 names the protocol results. */
export const MIOTSU_CONNECTION_ERROR_CODES = [
  'invalid_base_url',
  'not_a_saelix_connect_instance',
  'discovery_unreachable',
  'discovery_unavailable',
  'manifest_http_status',
  'manifest_redirect_invalid',
  'manifest_redirect_limit',
  'manifest_redirect_origin_unconfirmed',
  'manifest_redirect_address_rejected',
  'manifest_not_json',
  'manifest_too_large',
  'manifest_malformed',
  'manifest_invalid',
  'protocol_incompatible',
  'identity_invalid',
  'authentication_unsupported',
  'url_origin_rejected',
  'api_origin_rejected',
  'identity_conflict',
  'tls_untrusted'
] as const

export type MiotsuConnectionErrorCode = (typeof MIOTSU_CONNECTION_ERROR_CODES)[number]

export type MiotsuConnectionError = {
  code: MiotsuConnectionErrorCode
  message: string
  /** JSON Pointer from the manifest validator, when the failure came from a member. */
  path?: string
  /** HTTP status when the failure came from an unexpected response. */
  status?: number
}
