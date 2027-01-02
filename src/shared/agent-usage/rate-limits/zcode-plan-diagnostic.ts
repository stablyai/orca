import type { ProviderRateLimits } from './rate-limit-types'

export const ZCODE_UNSUPPORTED_RULES =
  'Custom rules in ZCode keep Orca from reading your plan. Save the plan API key below.'

// Only a selected Coding Plan blocked by overlay validation warrants the Settings hint.
export function hasZcodePlanRuleDiagnostic(usage: ProviderRateLimits | null | undefined): boolean {
  return (
    usage?.provider === 'zcode' &&
    usage.status === 'unavailable' &&
    usage.error === ZCODE_UNSUPPORTED_RULES
  )
}
