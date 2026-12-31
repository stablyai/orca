import type { ProviderRateLimits } from './rate-limit-types'

export const ZCODE_UNSUPPORTED_RULES =
  'Orca cannot read ZCode Coding Plan credentials with custom provider or model rules. Save a GLM Coding Plan API key in Settings → AI Provider Accounts.'

// Only a selected Coding Plan blocked by overlay validation warrants the Settings hint.
export function hasZcodePlanRuleDiagnostic(usage: ProviderRateLimits | null | undefined): boolean {
  return (
    usage?.provider === 'zcode' &&
    usage.status === 'unavailable' &&
    usage.error === ZCODE_UNSUPPORTED_RULES
  )
}
