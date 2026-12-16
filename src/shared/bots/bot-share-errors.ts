/** Codes sharing a bot throws, which the owner's dialogs map to their own words. */
export const BOT_SHARE_ERRORS = {
  blocked: 'bot_share_secret_found',
  noteSecret: 'bot_share_note_secret',
  expired: 'bot_share_preview_expired',
  prepareAgain: 'bot_share_prepare_again',
  stopped: 'bot_share_link_stopped',
  moved: 'bot_share_link_moved',
  /** The Orca Cloud this app talks to has bot sharing turned off. */
  unavailable: 'bot_share_unavailable',
  /** Orca Cloud refused the bot's picture. */
  avatarRefused: 'bot_share_avatar_refused',
  /** Over Orca Cloud's package size limits or the account's storage. */
  tooLarge: 'bot_share_too_large',
  /** Signed out of Orca. */
  signIn: 'bot_share_sign_in',
  /** The Orca sign-in needs renewing. */
  reconnect: 'bot_share_reconnect',
  /** Orca Cloud couldn't be reached: network, proxy, TLS, timeout, 429 or 5xx. */
  unreachable: 'bot_share_unreachable',
  /** The shared bot package requires a newer Orca schema. */
  newerSchema: 'bot-package-newer-schema',
  /** The shared bot package was damaged, unverifiable, or its download grant expired. */
  packageInvalid: 'bot_share_package_invalid'
} as const

export type BotShareErrorCode = (typeof BOT_SHARE_ERRORS)[keyof typeof BOT_SHARE_ERRORS]

const CODES = Object.values(BOT_SHARE_ERRORS)

const UNREACHABLE_CODES = [
  'skill-download-transport-failed',
  'skill-cloud-request-timeout',
  'skill_rate_limit_exceeded',
  'skill_download_disabled',
  'skill_remote_install_disabled',
  'skill_package_request_failed'
] as const

const INVALID_PACKAGE_CODES = [
  'skill-download-grant-expired',
  'skill-download-grant-expiry-invalid',
  'skill-download-size-mismatch',
  'skill-download-size-limit',
  'skill-download-size-invalid',
  'skill-download-archive-digest-mismatch',
  'skill-download-archive-identity-invalid',
  'skill-download-content-type-invalid',
  'skill-download-origin-rejected',
  'skill-download-url-rejected',
  'skill-download-redirect-limit',
  'skill-download-redirect-invalid',
  'skill-download-cross-origin-redirect',
  'skill-bundle-manifest-envelope-invalid',
  'skill-bundle-manifest-invalid',
  'skill-package-file-digest-mismatch',
  'skill-package-archive-digest-mismatch',
  'skill-package-expanded-size-limit',
  'skill-package-file-size-limit',
  'skill-package-total-size-limit',
  'skill-package-entry-limit',
  'skill-package-depth-limit',
  'skill-package-file-count-limit',
  'skill-package-link',
  'skill-package-special-file',
  'skill-package-skill-name-mismatch',
  'skill-path-escape',
  'skill-case-collision'
] as const

const BOT_PACKAGE_ERROR_RE = /\bbot-package-[a-z0-9-]+\b/
const SKILL_TAR_ERROR_RE = /\bskill-package-tar-[a-z0-9-]+\b/
const NETWORK_MESSAGE_RE =
  /\b(?:net::ERR_[A-Z0-9_]+|ERR_TLS_[A-Z0-9_]+|ERR_SSL_[A-Z0-9_]+|CERT_[A-Z0-9_]+|ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|fetch failed|Failed to fetch|Proxy settings are invalid)\b/
const TRANSPORT_ERRNO_RE =
  /^(?:ECONNREFUSED|ECONNRESET|ECONNABORTED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|EPIPE|ERR_TLS_[A-Z0-9_]+|ERR_SSL_[A-Z0-9_]+|ERR_CERT_[A-Z0-9_]+|CERT_[A-Z0-9_]+|UND_ERR_[A-Z0-9_]+|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE)$/

function errorCodeOf(value: unknown): string | null {
  if (!value || typeof value !== 'object' || !('code' in value)) {
    return null
  }
  return typeof value.code === 'string' ? value.code : null
}

/** True when a fetch/request error is a network, proxy, TLS or timeout failure. */
export function isBotShareTransportError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }
  if (
    error.message === 'skill-cloud-request-timeout' ||
    error.name === 'AbortError' ||
    error.name === 'TimeoutError' ||
    NETWORK_MESSAGE_RE.test(error.message)
  ) {
    return true
  }
  const ownCode = errorCodeOf(error)
  if (ownCode && TRANSPORT_ERRNO_RE.test(ownCode)) {
    return true
  }
  const causeCode = errorCodeOf(error.cause)
  return Boolean(causeCode && TRANSPORT_ERRNO_RE.test(causeCode))
}

/** The share code a failure carries, whichever host or wrapper it came through. */
export function classifyBotShareError(cause: unknown): BotShareErrorCode | null {
  const message = cause instanceof Error ? cause.message : ''
  const direct = CODES.find((code) => message.includes(code))
  if (direct) {
    return direct
  }
  if (UNREACHABLE_CODES.some((code) => message.includes(code)) || isBotShareTransportError(cause)) {
    return BOT_SHARE_ERRORS.unreachable
  }
  if (
    INVALID_PACKAGE_CODES.some((code) => message.includes(code)) ||
    BOT_PACKAGE_ERROR_RE.test(message) ||
    SKILL_TAR_ERROR_RE.test(message)
  ) {
    return BOT_SHARE_ERRORS.packageInvalid
  }
  return null
}
