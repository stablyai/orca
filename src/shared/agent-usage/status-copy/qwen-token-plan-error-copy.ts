import type { UsageCopyTranslate } from './usage-copy-translate'

export function qwenTokenPlanErrorCopy(
  p: { error: string | null; usageMetadata?: { failureKind?: string } | null },
  t: UsageCopyTranslate
): string | null {
  if (p.usageMetadata?.failureKind === 'stale-token') {
    return t(
      'auto.components.status.bar.tooltip.qwenTokenPlan.expired',
      'QwenCloud session expired. Sign in at home.qwencloud.com and paste a fresh Cookie header.'
    )
  }
  if (p.error === 'QwenCloud Token Plan request failed') {
    return t(
      'auto.components.status.bar.tooltip.qwenTokenPlan.requestFailed',
      'QwenCloud Token Plan request failed'
    )
  }
  return null
}
