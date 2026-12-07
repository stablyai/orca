// Global PR & CI updates mode and per-event toggles, including legacy-Hide upgrade migration.

export const PR_WATCH_MODES = ['wake', 'show', 'off'] as const
export type PrWatchMode = (typeof PR_WATCH_MODES)[number]
export const DEFAULT_PR_WATCH_EVENTS = {
  ciFailed: true,
  ciPassed: true,
  conflicts: true,
  humanComments: true,
  reviewBotComments: false,
  mergedOrClosed: true
}
export type PrWatchEventToggles = { [K in keyof typeof DEFAULT_PR_WATCH_EVENTS]: boolean }
export type PrWatchEventToggleKey = keyof PrWatchEventToggles
export type PrWatchSettings = {
  mode: PrWatchMode
  events: PrWatchEventToggles
  /** Set once when upgrading from legacy nativeChatCiResultLines=false so UI shows a one-time tip. */
  migratedFromLegacyHide?: boolean
  upgradeTipDismissed?: boolean
}
export type PrWatchSettingsPatch = {
  mode?: PrWatchMode
  events?: Partial<PrWatchEventToggles>
  upgradeTipDismissed?: boolean
}
export type PrWatchGlobalSettings = { prWatch?: PrWatchSettings }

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
const modeOf = (v: unknown): PrWatchMode | undefined =>
  v === 'wake' || v === 'show' || v === 'off' ? v : undefined

/** Prior-Hide (`nativeChatCiResultLines === false`) upgrades with `mode: 'wake'` ON + `migratedFromLegacyHide: true`. */
export function normalizePrWatchSettings(
  raw: unknown,
  legacyCiResultLines?: boolean,
  current?: PrWatchSettings
): PrWatchSettings {
  const input = isRec(raw) ? raw : null
  const base = current?.events ?? DEFAULT_PR_WATCH_EVENTS
  const explicitMode = modeOf(input?.mode)
  const ev = input && isRec(input.events) ? input.events : null
  const b = (k: PrWatchEventToggleKey) => (typeof ev?.[k] === 'boolean' ? ev[k] : base[k])
  const migrated =
    typeof input?.migratedFromLegacyHide === 'boolean'
      ? input.migratedFromLegacyHide
      : (current?.migratedFromLegacyHide ?? (!input && legacyCiResultLines === false))
  // Explicitly leaving wake mode acknowledges the upgrade so the one-time tip never resurfaces.
  const dismissed =
    typeof input?.upgradeTipDismissed === 'boolean'
      ? input.upgradeTipDismissed
      : explicitMode && explicitMode !== 'wake'
        ? true
        : current?.upgradeTipDismissed
  return {
    mode: explicitMode ?? current?.mode ?? 'wake',
    events: {
      ciFailed: b('ciFailed'),
      ciPassed: b('ciPassed'),
      conflicts: b('conflicts'),
      humanComments: b('humanComments'),
      reviewBotComments: b('reviewBotComments'),
      mergedOrClosed: b('mergedOrClosed')
    },
    ...(migrated ? { migratedFromLegacyHide: true } : {}),
    ...(dismissed ? { upgradeTipDismissed: true } : {})
  }
}

export const prWatchModeOf = (s?: { readonly prWatch?: PrWatchSettings } | null): PrWatchMode =>
  modeOf(s?.prWatch?.mode) ?? 'wake'
export const isPrWatchWakeEnabled = (s?: { readonly prWatch?: PrWatchSettings } | null): boolean =>
  prWatchModeOf(s) === 'wake'
export const shouldShowPrWatchUpgradeTip = (
  s?: { readonly prWatch?: PrWatchSettings } | null
): boolean =>
  s?.prWatch?.migratedFromLegacyHide === true &&
  s.prWatch.upgradeTipDismissed !== true &&
  prWatchModeOf(s) === 'wake'

/** Builds a normalized settings patch that keeps `nativeChatCiResultLines` aligned for older hosts. */
export function buildPrWatchSettingsPatch(
  current: PrWatchSettings | undefined,
  patch: PrWatchSettingsPatch
): { prWatch: PrWatchSettings; nativeChatCiResultLines: boolean } {
  const prWatch = normalizePrWatchSettings(patch, undefined, current)
  return { prWatch, nativeChatCiResultLines: prWatch.mode !== 'off' }
}

/** Normalizes incoming `prWatch` or legacy `nativeChatCiResultLines` writes for settings persistence. */
export function applyPrWatchSettingsUpdate(
  updates: { readonly prWatch?: unknown; readonly nativeChatCiResultLines?: unknown },
  current: { readonly prWatch?: PrWatchSettings; readonly nativeChatCiResultLines?: boolean }
): { prWatch?: PrWatchSettings; nativeChatCiResultLines?: boolean } {
  if ('prWatch' in updates) {
    const prWatch = normalizePrWatchSettings(
      updates.prWatch,
      current.nativeChatCiResultLines,
      current.prWatch
    )
    return { prWatch, nativeChatCiResultLines: prWatch.mode !== 'off' }
  }
  if (typeof updates.nativeChatCiResultLines !== 'boolean') {
    return {}
  }
  const base = normalizePrWatchSettings(current.prWatch, current.nativeChatCiResultLines)
  const mode: PrWatchMode = updates.nativeChatCiResultLines
    ? base.mode === 'off'
      ? 'wake'
      : base.mode
    : 'off'
  return mode === base.mode
    ? {}
    : {
        prWatch: normalizePrWatchSettings(
          { mode, upgradeTipDismissed: true },
          current.nativeChatCiResultLines,
          base
        )
      }
}

/** Internal state/safety-guard events (`pr_pushed`, `pr_ready`) stay enabled whenever mode is `'wake'`. */
export const isPrWatchEventEnabled = (
  settings: PrWatchSettings | undefined,
  event: PrWatchTriggerEventKind
): boolean =>
  event === 'pr_pushed' || event === 'pr_ready'
    ? true
    : (settings?.events ?? DEFAULT_PR_WATCH_EVENTS)[EVENT_TOGGLE_KEY[event]]
