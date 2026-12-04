export const PR_UPDATES_MODES = ['wake', 'show', 'off'] as const
export type PrUpdatesMode = (typeof PR_UPDATES_MODES)[number]

export const DEFAULT_PR_UPDATES_EVENTS = {
  ciFailed: true,
  ciPassed: true,
  humanFeedback: true,
  conflicts: true,
  reviewBots: false
} as const
export type PrUpdatesEventKey = keyof typeof DEFAULT_PR_UPDATES_EVENTS
export type PrUpdatesEvents = Record<PrUpdatesEventKey, boolean>
const EVENT_KEYS = Object.keys(DEFAULT_PR_UPDATES_EVENTS) as PrUpdatesEventKey[]

export type PrUpdatesSettings = {
  mode?: PrUpdatesMode
  events?: Partial<PrUpdatesEvents>
  /** True once a user who previously hid CI lines dismissed the upgrade wake tip. */
  wakeTipDismissed?: boolean
}

type Reader =
  | { readonly nativeChatCiResultLines?: unknown; readonly nativeChatPrUpdates?: unknown }
  | null
  | undefined

const isObj = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v)

export function normalizePrUpdatesSettings(value: unknown): PrUpdatesSettings | undefined {
  if (!isObj(value)) {
    return undefined
  }
  const mode = PR_UPDATES_MODES.includes(value.mode as PrUpdatesMode)
    ? (value.mode as PrUpdatesMode)
    : undefined
  const wakeTipDismissed = value.wakeTipDismissed === true ? true : undefined
  const raw = isObj(value.events) ? value.events : null
  const pairs = raw
    ? EVENT_KEYS.filter((k) => typeof raw[k] === 'boolean').map((k) => [k, raw[k]])
    : []
  const events =
    pairs.length > 0 ? (Object.fromEntries(pairs) as Partial<PrUpdatesEvents>) : undefined
  if (!mode && !events && !wakeTipDismissed) {
    return undefined
  }
  return {
    ...(mode ? { mode } : {}),
    ...(events ? { events } : {}),
    ...(wakeTipDismissed ? { wakeTipDismissed } : {})
  }
}

/** Defaults to 'wake' even when the user previously hid passive CI lines. */
export const resolvePrUpdatesMode = (s: Reader): PrUpdatesMode =>
  normalizePrUpdatesSettings(s?.nativeChatPrUpdates)?.mode ?? 'wake'

export const prUpdatesWakesAgents = (s: Reader): boolean => resolvePrUpdatesMode(s) === 'wake'

export function prUpdatesShowsLines(s: Reader): boolean {
  const mode = normalizePrUpdatesSettings(s?.nativeChatPrUpdates)?.mode
  return mode !== undefined ? mode !== 'off' : s?.nativeChatCiResultLines !== false
}

export const resolvePrUpdatesEvents = (s: Reader): PrUpdatesEvents => ({
  ...DEFAULT_PR_UPDATES_EVENTS,
  ...normalizePrUpdatesSettings(s?.nativeChatPrUpdates)?.events
})
