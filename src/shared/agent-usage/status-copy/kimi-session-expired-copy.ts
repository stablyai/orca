import {
  formatRateLimitUserFacingError,
  getKnownRateLimitErrorKey
} from './rate-limit-user-facing-error'
import type { UsageCopyTranslate } from './usage-copy-translate'
import type { UsageStatusCopySource } from './usage-error-copy'

const KIMI_SESSION_EXPIRED_KEYS: ReadonlySet<string> = new Set([
  'auto.lib.rateLimits.errors.kimiSessionExpiredLocal',
  'auto.lib.rateLimits.errors.kimiSessionExpiredWsl',
  'auto.lib.rateLimits.errors.kimiSessionExpiredWslDefault'
])

/** Kimi's expired-session copy, which names where to run kimi (this computer or a WSL distro); null for other errors. */
export function formatKimiSessionExpired(
  p: UsageStatusCopySource,
  t: UsageCopyTranslate
): string | null {
  if (p.provider !== 'kimi') {
    return null
  }
  const key = getKnownRateLimitErrorKey(p.error)
  return key && KIMI_SESSION_EXPIRED_KEYS.has(key)
    ? formatRateLimitUserFacingError(p.error, t)
    : null
}
