import {
  getProviderDisplayName,
  isGrokBuildUsage,
  type ProviderUsageIdentity
} from '../display/usage-provider-windows'

export function getUsageDisplayName(
  p: ProviderUsageIdentity,
  t: (key: string, fallback: string) => string
): string {
  return isGrokBuildUsage(p)
    ? t('usage.grokBuild', 'Grok Build')
    : getProviderDisplayName(p.provider)
}
