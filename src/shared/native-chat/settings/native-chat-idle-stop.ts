import { botHomes } from '../../bots/chats/bot-home-of'

export type NativeChatIdleStopSettings = {
  /** Minutes a chat sits idle before Orca stops its agent process; 0 never stops it. */
  nativeChatIdleStopMinutes?: number
  /** The same for a chat with no tab (a bot's background run, a worker), never a Home Chat; 0
   *  leaves those to `nativeChatIdleStopMinutes`. */
  nativeChatBackgroundIdleStopMinutes?: number
}

export const NATIVE_CHAT_IDLE_STOP_NEVER = 0
export const DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES = 30
export const DEFAULT_NATIVE_CHAT_BACKGROUND_IDLE_STOP_MINUTES = 15
export const NATIVE_CHAT_IDLE_STOP_MINUTE_CHOICES: readonly number[] = [
  15,
  30,
  60,
  120,
  240,
  480,
  1440,
  NATIVE_CHAT_IDLE_STOP_NEVER
]

type IdleStopKey = keyof NativeChatIdleStopSettings
/** Persisted settings are untrusted. */
type SavedIdleStopSettings = Readonly<Partial<Record<IdleStopKey, unknown>>> | null | undefined

const IDLE_STOP_DEFAULTS: Record<IdleStopKey, number> = {
  nativeChatIdleStopMinutes: DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES,
  nativeChatBackgroundIdleStopMinutes: DEFAULT_NATIVE_CHAT_BACKGROUND_IDLE_STOP_MINUTES
}

/** Saved minutes as given, or the default when absent or unusable; persisted settings are untrusted. */
export function nativeChatIdleStopMinutes(
  settings: SavedIdleStopSettings,
  key: IdleStopKey = 'nativeChatIdleStopMinutes'
): number {
  const minutes = settings?.[key]
  return typeof minutes === 'number' && Number.isFinite(minutes) && minutes >= 0
    ? minutes
    : IDLE_STOP_DEFAULTS[key]
}

/** Idle window before Orca stops a chat's agent; null never stops it. */
export function nativeChatIdleStopMs(
  settings: SavedIdleStopSettings,
  key: IdleStopKey = 'nativeChatIdleStopMinutes'
): number | null {
  const minutes = nativeChatIdleStopMinutes(settings, key)
  return minutes === NATIVE_CHAT_IDLE_STOP_NEVER ? null : minutes * 60_000
}

/** The window for a chat with no tab; a bot's Home Chats (the owner's and each teammate's) keep
 *  the general one. */
export function nativeChatBackgroundIdleStopMs(
  settings: SavedIdleStopSettings,
  bots: readonly Parameters<typeof botHomes>[0][],
  sessionId: string
): number | null {
  return bots.some((bot) => botHomes(bot).some((home) => home.sessionId === sessionId))
    ? null
    : nativeChatIdleStopMs(settings, 'nativeChatBackgroundIdleStopMinutes')
}
