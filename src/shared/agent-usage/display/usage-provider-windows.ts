import type {
  PrepaidAccountBalance,
  ProviderRateLimits,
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
  buckets?: readonly (RateLimitWindow & { name: string })[]
  weeklyBuckets?: readonly (RateLimitWindow & { name: string })[]
  prepaidBalance?: PrepaidAccountBalance | null
}

export type UsageWindowSection =
  | { kind: 'bucket'; name: string; window: RateLimitWindow; weekly?: true }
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
  deepseek: 'DeepSeek'
} satisfies Record<ProviderRateLimits['provider'], string>

// A provider id from a newer host falls back to the id itself.
export function getProviderDisplayName(provider: string): string {
  return Object.hasOwn(PROVIDER_DISPLAY_NAMES, provider)
    ? PROVIDER_DISPLAY_NAMES[provider]
    : provider
}

export function hasUsageData(provider: ProviderUsageWindows): boolean {
  return Boolean(
    provider.session ||
    provider.weekly ||
    provider.fableWeekly ||
    provider.monthly ||
    (provider.buckets && provider.buckets.length > 0) ||
    provider.weeklyBuckets?.length ||
    provider.prepaidBalance
  )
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
    return [
      ...p.buckets.map((bucket) => ({
        kind: 'bucket' as const,
        name: bucket.name,
        window: bucket
      })),
      // Include Cursor’s monthly plan total because pools can understate proximity to its cap.
      ...(p.monthly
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

/** Detail views include additional model readings without changing the automatic headline. */
export function getUsageDetailWindowSections(p: ProviderUsageWindows): UsageWindowSection[] {
  const sections = getUsageWindowSections(p)
  if (!p.weeklyBuckets?.length) {
    return sections
  }
  return [
    ...sections.filter((s) => !(p.provider === 'minimax' && s.kind === 'weekly')),
    ...p.weeklyBuckets.map((window) => ({
      kind: 'bucket' as const,
      name: window.name,
      window,
      weekly: true as const
    }))
  ]
}
