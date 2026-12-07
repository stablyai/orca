// Global PR & CI updates mode and per-event toggles, including legacy-Hide upgrade migration.

export const PR_WATCH_MODES = ['wake', 'show', 'off'] as const
export type PrWatchMode = (typeof PR_WATCH_MODES)[number]
export type PrWatchEventToggles = {
  ciFailed: boolean
  ciPassed: boolean
  conflicts: boolean
  humanComments: boolean
  reviewBotComments: boolean
  mergedOrClosed: boolean
}
export type PrWatchEventToggleKey = keyof PrWatchEventToggles
export type PrWatchSettings = {
  mode: PrWatchMode
  events: PrWatchEventToggles
  /** Set once when upgrading from legacy nativeChatCiResultLines=false so UI shows a one-time tip. */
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
const b = (r: Record<string, unknown> | null, k: string, fb: boolean): boolean =>
  r && typeof r[k] === 'boolean' ? r[k] : fb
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
  const mode = explicitMode ?? current?.mode ?? 'wake'
  const ev = input && isRec(input.events) ? input.events : null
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

export const prWatchModeOf = (
  settings: { readonly prWatch?: PrWatchSettings } | null | undefined
): PrWatchMode => modeOf(settings?.prWatch?.mode) ?? 'wake'

export const isPrWatchWakeEnabled = (
  settings: { readonly prWatch?: PrWatchSettings } | null | undefined
): boolean => prWatchModeOf(settings) === 'wake'

export const shouldShowPrWatchUpgradeTip = (
  settings: { readonly prWatch?: PrWatchSettings } | null | undefined
): boolean =>
  settings?.prWatch?.migratedFromLegacyHide === true &&
  settings.prWatch.upgradeTipDismissed !== true &&
  prWatchModeOf(settings) === 'wake'

/** Builds a normalized settings patch that keeps `nativeChatCiResultLines` aligned for older hosts. */
export function buildPrWatchSettingsPatch(
  current: PrWatchSettings | undefined,
  patch: {
    mode?: PrWatchMode
    events?: Partial<PrWatchEventToggles>
    upgradeTipDismissed?: boolean
  }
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
  if (typeof updates.nativeChatCiResultLines === 'boolean') {
    const base = normalizePrWatchSettings(current.prWatch, current.nativeChatCiResultLines)
    const nextMode: PrWatchMode = updates.nativeChatCiResultLines
      ? base.mode === 'off'
        ? 'wake'
        : base.mode
      : 'off'
    if (nextMode !== base.mode) {
      return {
        prWatch: normalizePrWatchSettings(
          { mode: nextMode, upgradeTipDismissed: true },
          current.nativeChatCiResultLines,
          base
        )
      }
    }
  }
  return {}
}

/** Internal state/safety-guard events (`pr_pushed`, `pr_ready`) stay enabled whenever mode is `'wake'`. */
export const isPrWatchEventEnabled = (
  settings: PrWatchSettings | undefined,
  event: PrWatchTriggerEventKind
): boolean =>
  event === 'pr_pushed' || event === 'pr_ready'
    ? true
    : (settings?.events ?? DEFAULT_PR_WATCH_EVENTS)[EVENT_TOGGLE_KEY[event]]
