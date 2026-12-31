import type { SystemDefaultUsageProvider, TargetUsageReadProvider } from './rate-limit-types'

/** Whether Orca has no saved accounts to choose from, so a target's own sign-in is always read. */
export function isSystemDefaultUsageProvider(
  provider: TargetUsageReadProvider
): provider is SystemDefaultUsageProvider {
  return provider === 'copilot' || provider === 'grok'
}
