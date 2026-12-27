import {
  CURSOR_MODELS_BUCKET_NAME,
  CURSOR_OTHER_MODELS_BUCKET_NAME
} from '../rate-limits/cursor-usage-buckets'
import type {
  ExtraUsageBalance,
  PrepaidAccountBalance,
  ProviderRateLimits,
  RateLimitBucket,
  RateLimitWindow
} from '../rate-limits/rate-limit-types'

export const WEEKLY_WINDOW_MINUTES = 10_080

// Structural so mobile's decoded snapshot, whose provider id is any string, fits too.
type ProviderUsageWindows = {
  provider: string
  session: RateLimitWindow | null
  weekly: RateLimitWindow | null
  fableWeekly?: RateLimitWindow | null
  monthly?: RateLimitWindow | null
  buckets?: readonly (RateLimitWindow & { name: string; group?: string })[]
  prepaidBalance?: PrepaidAccountBalance | null
}

export type UsageWindowSection =
  | { kind: 'bucket'; name: string; window: RateLimitBucket }
  | {
      kind: 'session' | 'weekly' | 'fableWeekly' | 'monthly' | 'plan' | 'mcp'
      window: RateLimitWindow | null
    }

// `satisfies` makes a provider added to ProviderRateLimits fail the typecheck until it has a name.
const PROVIDER_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
  'opencode-go': 'OpenCode Go',
  kimi: 'Kimi',
  minimax: 'MiniMax',
  grok: 'Grok',
  antigravity: 'Antigravity',
  zcode: 'ZCode',
  cursor: 'Cursor',
  copilot: 'Copilot',
  muse: 'Muse',
  deepseek: 'DeepSeek',
  codebuddy: 'CodeBuddy',
  'mistral-vibe': 'Mistral Vibe'
} satisfies Record<ProviderRateLimits['provider'], string>

// A provider id from a newer host falls back to the id itself.
export function getProviderDisplayName(provider: string): string {
  return Object.hasOwn(PROVIDER_DISPLAY_NAMES, provider)
    ? PROVIDER_DISPLAY_NAMES[provider]
    : provider
}

type SpendWithoutLimit = Extract<ExtraUsageBalance, { unit: 'currency' }> & { spent: number }

/** Spend reported with no limit or balance beside it, which does not prove the account is unlimited. */
export function isSpendWithoutLimit(
  extra: ExtraUsageBalance | null | undefined
): extra is SpendWithoutLimit {
  return (
    extra?.unit === 'currency' &&
    extra.enabled &&
    extra.spent !== null &&
    extra.spendLimit === null &&
    extra.balance === null
  )
}

/** Everything the desktop shows; mobile has no spend label, so it asks hasWindowsOrPrepaidBalance. */
export function hasUsageData(provider: ProviderRateLimits): boolean {
  return (
    hasWindowsOrPrepaidBalance(provider) ||
    isSpendWithoutLimit(provider.extraUsage) ||
    (provider.provider === 'codebuddy' && provider.extraUsage?.unit === 'credits')
  )
}

/** Credits-only reading: the balance is the whole value, so an error beside it must stay visible. */
export function hasCreditsOnlyBalance(provider: ProviderRateLimits): boolean {
  return (
    provider.extraUsage?.unit === 'credits' &&
    provider.extraUsage.enabled &&
    !hasWindowsOrPrepaidBalance(provider)
  )
}

export function hasWindowsOrPrepaidBalance(provider: ProviderUsageWindows): boolean {
  return Boolean(
    provider.session ||
    provider.weekly ||
    provider.fableWeekly ||
    provider.monthly ||
    (provider.buckets && provider.buckets.length > 0) ||
    provider.prepaidBalance
  )
}

// Shortest window first; an unknown window (0) sorts last. Stable, so ties keep the provider's order.
export function compareUsageWindows(a: RateLimitWindow, b: RateLimitWindow): number {
  if (a.windowMinutes === b.windowMinutes) {
    return 0
  }
  if (a.windowMinutes === 0) {
    return 1
  }
  if (b.windowMinutes === 0) {
    return -1
  }
  return a.windowMinutes - b.windowMinutes
}

// Why: providers list a pool's windows in any order; 5h before weekly keeps rows comparable.
function orderBucketsWithinPools<T extends RateLimitWindow & { group?: string }>(
  buckets: readonly T[]
): readonly T[] {
  if (!buckets.some((bucket) => bucket.group !== undefined)) {
    return buckets
  }
  const poolStart = new Map<string, number>()
  const ranked = buckets.map((bucket, index) => {
    const start = bucket.group === undefined ? index : (poolStart.get(bucket.group) ?? index)
    if (bucket.group !== undefined) {
      poolStart.set(bucket.group, start)
    }
    return { bucket, start }
  })
  return ranked
    .sort((a, b) => a.start - b.start || compareUsageWindows(a.bucket, b.bucket))
    .map(({ bucket }) => bucket)
}

/** The usage windows a provider shows, in order; session and weekly stay as null placeholders. */
export function getUsageWindowSections(p: ProviderUsageWindows): UsageWindowSection[] {
  if (p.buckets?.length) {
    // Drop the rollup only when it repeats a listed weekly pool.
    const { weekly } = p
    const weeklyDuplicatesBucket =
      weekly !== null &&
      p.buckets.some(
        (bucket) =>
          bucket.windowMinutes === WEEKLY_WINDOW_MINUTES &&
          bucket.usedPercent === weekly.usedPercent &&
          bucket.resetsAt === weekly.resetsAt
      )
    // Omit Cursor's duplicate monthly plan total only when model pool rows are already shown (#49904).
    const cursorShowsModelPools =
      p.provider === 'cursor' &&
      p.buckets.some(
        (bucket) =>
          bucket.name === CURSOR_MODELS_BUCKET_NAME ||
          bucket.name === CURSOR_OTHER_MODELS_BUCKET_NAME
      )
    return [
      ...orderBucketsWithinPools(p.buckets).map((bucket) => ({
        kind: 'bucket' as const,
        name: bucket.name,
        window: bucket
      })),
      ...(p.monthly && !cursorShowsModelPools
        ? [
            {
              kind: p.provider === 'cursor' ? ('plan' as const) : ('monthly' as const),
              window: p.monthly
            }
          ]
        : []),
      ...(weeklyDuplicatesBucket || p.provider === 'copilot'
        ? []
        : [{ kind: 'weekly' as const, window: p.weekly }])
    ]
  }
  const sections: UsageWindowSection[] = [
    { kind: 'session', window: p.session },
    { kind: 'weekly', window: p.weekly }
  ]
  if (p.fableWeekly) {
    sections.push({ kind: 'fableWeekly', window: p.fableWeekly })
  }
  if (p.monthly) {
    sections.push({ kind: p.provider === 'zcode' ? 'mcp' : 'monthly', window: p.monthly })
  }
  return sections
}
