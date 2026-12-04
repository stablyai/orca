// Global PR-watch mode and per-event toggles, including legacy-Hide upgrade migration.

export type PrWatchMode = 'wake' | 'show' | 'off'
export type PrWatchEventToggles = {
  ciFailed: boolean
  ciPassed: boolean
  conflicts: boolean
  humanComments: boolean
  reviewBotComments: boolean
  mergedOrClosed: boolean
}
export type PrWatchSettings = {
  mode: PrWatchMode
  events: PrWatchEventToggles
  /** Set once when upgrading from legacy nativeChatOpenedPullRequests=false so UI shows a one-time tip. */
  migratedFromLegacyHide?: boolean
  upgradeTipDismissed?: boolean
}
export type PrWatchGlobalSettings = { prWatch?: PrWatchSettings }

export const DEFAULT_PR_WATCH_EVENTS: PrWatchEventToggles = {
  ciFailed: true,
  ciPassed: true,
  conflicts: true,
  humanComments: true,
  reviewBotComments: false,
  mergedOrClosed: true
}
export const defaultPrWatchSettings = (): PrWatchSettings => ({
  mode: 'wake',
  events: { ...DEFAULT_PR_WATCH_EVENTS }
})

const EVENT_TOGGLE_KEY = {
  ci_failed: 'ciFailed',
  ci_passed: 'ciPassed',
  pr_conflicted: 'conflicts',
  review: 'humanComments',
  review_comment: 'humanComments',
  comment: 'humanComments',
  pr_merged: 'mergedOrClosed',
  pr_closed: 'mergedOrClosed'
} as const
export type PrWatchTriggerEventKind = keyof typeof EVENT_TOGGLE_KEY | 'pr_pushed' | 'pr_ready'

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const b = (r: Record<string, unknown> | null, k: string, fb: boolean) =>
  r && typeof r[k] === 'boolean' ? r[k] : fb

/** Users who previously clicked Hide (`nativeChatOpenedPullRequests === false`) still upgrade with `mode: 'wake'` ON + `migratedFromLegacyHide: true`. */
export function normalizePrWatchSettings(
  raw: unknown,
  legacyOpenedPullRequests?: boolean,
  current?: PrWatchSettings
): PrWatchSettings {
  const input = isRec(raw) ? raw : null
  const base = current?.events ?? DEFAULT_PR_WATCH_EVENTS
  const mode: PrWatchMode =
    input?.mode === 'wake' || input?.mode === 'show' || input?.mode === 'off'
      ? input.mode
      : (current?.mode ?? 'wake')
  const ev = input && isRec(input.events) ? input.events : null
  const migrated =
    typeof input?.migratedFromLegacyHide === 'boolean'
      ? input.migratedFromLegacyHide
      : (current?.migratedFromLegacyHide ?? (!input && legacyOpenedPullRequests === false))
  const dismissed =
    typeof input?.upgradeTipDismissed === 'boolean'
      ? input.upgradeTipDismissed
      : current?.upgradeTipDismissed
  return {
    mode,
    events: {
      ciFailed: b(ev, 'ciFailed', base.ciFailed),
      ciPassed: b(ev, 'ciPassed', base.ciPassed),
      conflicts: b(ev, 'conflicts', base.conflicts),
      humanComments: b(ev, 'humanComments', base.humanComments),
      reviewBotComments: b(ev, 'reviewBotComments', base.reviewBotComments),
      mergedOrClosed: b(ev, 'mergedOrClosed', base.mergedOrClosed)
    },
    ...(migrated ? { migratedFromLegacyHide: true } : {}),
    ...(dismissed ? { upgradeTipDismissed: true } : {})
  }
}

/** Internal state/safety-guard events (`pr_pushed`, `pr_ready`) stay enabled whenever mode is `'wake'`. */
export function isPrWatchEventEnabled(
  settings: PrWatchSettings | undefined,
  event: PrWatchTriggerEventKind
): boolean {
  if (event === 'pr_pushed' || event === 'pr_ready') {
    return true
  }
  return (settings?.events ?? DEFAULT_PR_WATCH_EVENTS)[EVENT_TOGGLE_KEY[event]]
}
