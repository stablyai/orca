import { KNOWN_RATE_LIMIT_ERRORS } from './rate-limit-user-facing-error-catalog'
import type { RateLimitKnownError } from './rate-limit-user-facing-error-types'
import type { UsageCopyTranslate } from './usage-copy-translate'

type KnownRateLimitErrorMatch = {
  known: RateLimitKnownError
  match: RegExpMatchArray | null
  suffix: string
}

function findKnownRateLimitError(message: string): KnownRateLimitErrorMatch | null {
  for (const known of KNOWN_RATE_LIMIT_ERRORS) {
    if (typeof known.test === 'string') {
      if (message === known.test) {
        return { known, match: null, suffix: '' }
      }
      // Why: macOS Tailscale DNS hint appends after the base English error.
      if (message.startsWith(`${known.test} `)) {
        return { known, match: null, suffix: message.slice(known.test.length) }
      }
      continue
    }
    const match = message.match(known.test)
    if (match) {
      return { known, match, suffix: '' }
    }
  }
  return null
}

/** The catalog key a raw error maps to, or null when the catalog does not know it. */
export function getKnownRateLimitErrorKey(raw: string | null | undefined): string | null {
  const message = raw?.trim()
  return message ? (findKnownRateLimitError(message)?.known.key ?? null) : null
}

export function formatRateLimitUserFacingError(
  raw: string | null | undefined,
  t: UsageCopyTranslate
): string {
  if (!raw?.trim()) {
    return ''
  }
  const message = raw.trim()
  const invalidWorkspace = message.match(/^Invalid workspace ID format:(.*)$/i)
  if (invalidWorkspace) {
    return `${t('auto.lib.rateLimits.errors.opencodeInvalidWorkspaceId', 'Invalid workspace ID format')}:${invalidWorkspace[1]}`
  }
  const found = findKnownRateLimitError(message)
  if (!found) {
    return message
  }
  const { known, match, suffix } = found
  return `${t(known.key, known.fallback, match ? known.vars?.(match) : undefined)}${suffix}`
}
