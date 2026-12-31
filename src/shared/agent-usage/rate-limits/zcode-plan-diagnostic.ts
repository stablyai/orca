import type { ProviderRateLimits } from './rate-limit-types'

export const ZCODE_UNSUPPORTED_RULES =
  'Orca cannot automatically read Coding Plan credentials with these ZCode provider or model rules. Save a GLM Coding Plan API key in Settings > Accounts.'

// Only a selected plan blocked by overlay validation warrants a setup hint.
// A missing ZCode installation also reports unavailable with missing credentials.
export function hasZcodePlanRuleDiagnostic(usage: ProviderRateLimits | null | undefined): boolean {
  return (
    usage?.provider === 'zcode' &&
    usage.status === 'unavailable' &&
    usage.error === ZCODE_UNSUPPORTED_RULES
  )
}
