// Per-bot throttling and routing for routine Orca system wake-ups (stale-item nudges, repeated
// unanswered-question reminders, and 3-day Waiting check-backs).
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** Choices in order, as Settings offers them: hours between batched system wake-ups, or never. */
export const BOT_SYSTEM_WAKE_THROTTLE_CHOICES = [1, 2, 4, 8, 24, 'never'] as const
export const BOT_SYSTEM_WAKE_THROTTLE_DEFAULT_HOURS = 4
export const BOT_SYSTEM_WAKE_THROTTLE_DEFAULT_MS =
  BOT_SYSTEM_WAKE_THROTTLE_DEFAULT_HOURS * 60 * 60 * 1000

export const BotSystemWakeThrottleSchema = lazyZodSchema(() =>
  z.union([
    z.literal(1),
    z.literal(2),
    z.literal(4),
    z.literal(8),
    z.literal(24),
    z.literal('never')
  ])
)
export type BotSystemWakeThrottle = z.infer<typeof BotSystemWakeThrottleSchema>

/** Where routine Orca check-backs run: the item's chat (default) or a fresh lightweight chat. */
const BOT_SYSTEM_WAKE_CONTEXT_CHOICES = ['home', 'new'] as const
export const BotSystemWakeContextSchema = lazyZodSchema(() =>
  z.enum(BOT_SYSTEM_WAKE_CONTEXT_CHOICES)
)
type BotSystemWakeContext = z.infer<typeof BotSystemWakeContextSchema>

/** Cooldown in milliseconds for stale-item nudges and unanswered reminders; null when disabled. */
export function botSystemWakeThrottleMs(value: BotSystemWakeThrottle | undefined): number | null {
  if (value === 'never') {
    return null
  }
  return (value ?? BOT_SYSTEM_WAKE_THROTTLE_DEFAULT_HOURS) * 60 * 60 * 1000
}

/** Batching cooldown in milliseconds for 3-day Waiting check-backs (falls back to default when nudges are off). */
export function botWaitingCheckBackThrottleMs(value: BotSystemWakeThrottle | undefined): number {
  return (
    (typeof value === 'number' ? value : BOT_SYSTEM_WAKE_THROTTLE_DEFAULT_HOURS) * 60 * 60 * 1000
  )
}

export function botSystemWakeContext(
  value: BotSystemWakeContext | undefined
): BotSystemWakeContext {
  return value ?? 'home'
}
