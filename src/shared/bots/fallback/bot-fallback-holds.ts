// Which of a bot's chats a usage limit moved off its agent, and until when they stay there.
import type { Bot, BotFallbackHold } from '../core/bot-record-schemas'

/** Bounds the saved record only; released holds go first, so chats still held keep theirs. */
const BOT_MAX_FALLBACK_HOLDS = 200

export function withFallbackHold(
  holds: readonly BotFallbackHold[] | undefined,
  hold: BotFallbackHold
): BotFallbackHold[] {
  const kept = (holds ?? []).filter((saved) => saved.sessionId !== hold.sessionId)
  const excess = kept.length + 1 - BOT_MAX_FALLBACK_HOLDS
  if (excess <= 0) {
    return [...kept, hold]
  }
  const dropped = new Set(
    [...kept.filter((saved) => saved.released), ...kept.filter((saved) => !saved.released)].slice(
      0,
      excess
    )
  )
  return [...kept.filter((saved) => !dropped.has(saved)), hold]
}

/** `next` with every hold released when its agent changed, so changing it and back does not bring
 *  an old hold to life again. */
export function releaseFallbackHoldsOnAgentChange(previous: Pick<Bot, 'agent'>, next: Bot): Bot {
  return next.agent === previous.agent || !next.fallbackHolds?.length
    ? next
    : { ...next, fallbackHolds: next.fallbackHolds.map((hold) => ({ ...hold, released: true })) }
}

/** Whether a usage limit moved chat `sessionId` onto `provider`: 'held' there while the owner keeps
 *  the bot's agent, 'released' once they changed it. */
export function botFallbackHoldState(
  bot: Pick<Bot, 'agent' | 'fallbackHolds'>,
  sessionId: string,
  provider: string
): 'held' | 'released' | undefined {
  const hold = bot.fallbackHolds?.find((saved) => saved.sessionId === sessionId)
  if (hold?.to !== provider) {
    return undefined
  }
  return hold.released || hold.botAgent !== bot.agent ? 'released' : 'held'
}
