import type { ProviderRateLimits, RateLimitWindow } from '../rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from './usage-percentage-display'

// Same keys and formats as the mobile app's composer and rail usage preferences.
export const USAGE_WINDOW_CHOICE_KEY = 'orca:composerUsageWindow'
export const USAGE_PACE_COLOR_THRESHOLDS_KEY = 'orca:usagePaceColorThresholds'

/** Which window the usage indicators show: the 5-hour session or the weekly window. */
export type UsageWindowChoice = 'session' | 'weekly'

export function parseUsageWindowChoice(raw: string | null | undefined): UsageWindowChoice {
  return raw === 'weekly' ? 'weekly' : 'session'
}

export type UsagePaceColorBand = 'green' | 'yellow' | 'red'

export type UsagePaceColorThresholds = {
  /** Max percentage points over even pace that still reads green (inclusive). */
  greenMaxOverPacePct: number
  /** Max percentage points over even pace that still reads yellow (inclusive); above is red. */
  yellowMaxOverPacePct: number
}

export const DEFAULT_USAGE_PACE_COLOR_THRESHOLDS: UsagePaceColorThresholds = {
  greenMaxOverPacePct: 5,
  yellowMaxOverPacePct: 10
}

export const USAGE_PACE_THRESHOLD_MIN = 0
export const USAGE_PACE_THRESHOLD_MAX = 50

// Absorbs IEEE-754 subtraction drift (e.g. 20.1 - 15.1 = 5.000000000000002) at exact boundaries.
const BOUNDARY_EPSILON = 1e-9

function clampThreshold(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback
  }
  return Math.min(USAGE_PACE_THRESHOLD_MAX, Math.max(USAGE_PACE_THRESHOLD_MIN, Math.round(value)))
}

/** Yellow never sits below green; out-of-range or missing values fall back to the defaults. */
export function normalizeUsagePaceColorThresholds(input: unknown): UsagePaceColorThresholds {
  const record = typeof input === 'object' && input !== null ? input : {}
  const green = clampThreshold(
    'greenMaxOverPacePct' in record ? record.greenMaxOverPacePct : undefined,
    DEFAULT_USAGE_PACE_COLOR_THRESHOLDS.greenMaxOverPacePct
  )
  const yellow = clampThreshold(
    'yellowMaxOverPacePct' in record ? record.yellowMaxOverPacePct : undefined,
    DEFAULT_USAGE_PACE_COLOR_THRESHOLDS.yellowMaxOverPacePct
  )
  return { greenMaxOverPacePct: green, yellowMaxOverPacePct: Math.max(green, yellow) }
}

export function parseUsagePaceColorThresholds(
  raw: string | null | undefined
): UsagePaceColorThresholds {
  if (!raw) {
    return DEFAULT_USAGE_PACE_COLOR_THRESHOLDS
  }
  try {
    return normalizeUsagePaceColorThresholds(JSON.parse(raw))
  } catch {
    return DEFAULT_USAGE_PACE_COLOR_THRESHOLDS
  }
}

export function serializeUsagePaceColorThresholds(thresholds: UsagePaceColorThresholds): string {
  return JSON.stringify(normalizeUsagePaceColorThresholds(thresholds))
}

/** Where an even burn puts usage now (0–100), or null when the reset time is unavailable or stale. */
export function usageExpectedPercent(
  window: Pick<RateLimitWindow, 'windowMinutes' | 'resetsAt'>,
  now: number
): number | null {
  const windowMs = window.windowMinutes * 60_000
  if (window.resetsAt == null || windowMs <= 0) {
    return null
  }
  const remainingMs = window.resetsAt - now
  if (remainingMs <= 0 || remainingMs >= windowMs) {
    return null
  }
  return ((windowMs - remainingMs) / windowMs) * 100
}

/** Where an even burn puts the fill now (0–100), mirrored when the indicator counts what remains. */
export function usagePaceMarkerPercent(
  window: Pick<RateLimitWindow, 'windowMinutes' | 'resetsAt'>,
  now: number,
  display: UsagePercentageDisplay
): number | null {
  const elapsed = usageExpectedPercent(window, now)
  if (elapsed === null) {
    return null
  }
  return display === 'remaining' ? 100 - elapsed : elapsed
}

/** How far usage runs over even pace; null when either percent is unavailable. */
export function usagePaceColorBand(
  usedPercent: number | null,
  expectedPercent: number | null,
  thresholds: UsagePaceColorThresholds
): UsagePaceColorBand | null {
  if (
    usedPercent == null ||
    !Number.isFinite(usedPercent) ||
    expectedPercent == null ||
    !Number.isFinite(expectedPercent)
  ) {
    return null
  }
  const delta = usedPercent - expectedPercent
  if (delta <= thresholds.greenMaxOverPacePct + BOUNDARY_EPSILON) {
    return 'green'
  }
  if (delta <= thresholds.yellowMaxOverPacePct + BOUNDARY_EPSILON) {
    return 'yellow'
  }
  return 'red'
}

/** A live window's band at `now`; exhausted reads red, an unknown pace falls back to the used level. */
export function usageWindowPaceBand(
  window: RateLimitWindow,
  now: number,
  thresholds: UsagePaceColorThresholds
): UsagePaceColorBand {
  const used = Number.isFinite(window.usedPercent)
    ? Math.max(0, Math.min(100, window.usedPercent))
    : 0
  if (used >= 100) {
    return 'red'
  }
  const band = usagePaceColorBand(used, usageExpectedPercent(window, now), thresholds)
  if (band) {
    return band
  }
  return used >= 90 ? 'red' : used >= 80 ? 'yellow' : 'green'
}

/** The chosen window, else the other standard one, else the most used of the provider's other windows. */
export function pickUsageWindow(
  p: Pick<ProviderRateLimits, 'session' | 'weekly' | 'fableWeekly' | 'monthly' | 'buckets'>,
  choice: UsageWindowChoice
): RateLimitWindow | null {
  const chosen = choice === 'session' ? p.session : p.weekly
  const other = choice === 'session' ? p.weekly : p.session
  if (chosen) {
    return chosen
  }
  if (other) {
    return other
  }
  const rest = [p.fableWeekly, p.monthly, ...(p.buckets ?? [])].filter(
    (window): window is RateLimitWindow => window != null
  )
  return rest.reduce<RateLimitWindow | null>(
    (tightest, window) =>
      !tightest || window.usedPercent > tightest.usedPercent ? window : tightest,
    null
  )
}

const AGENT_USAGE_PROVIDERS: Readonly<Record<string, ProviderRateLimits['provider']>> = {
  claude: 'claude',
  'claude-agent-teams': 'claude',
  codex: 'codex',
  gemini: 'gemini',
  opencode: 'opencode-go',
  opencode2: 'opencode-go',
  kimi: 'kimi',
  antigravity: 'antigravity',
  grok: 'grok',
  cursor: 'cursor',
  zcode: 'zcode',
  muse: 'muse',
  copilot: 'copilot'
}

/** The usage provider whose plan an agent spends; agents that bring their own keys have none. */
export function usageProviderForAgent(
  agent: string | null | undefined
): ProviderRateLimits['provider'] | null {
  return agent && Object.hasOwn(AGENT_USAGE_PROVIDERS, agent) ? AGENT_USAGE_PROVIDERS[agent] : null
}
