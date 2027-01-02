// Which of a bot's chats a usage limit moved off its agent, and until when they stay there.
import type { Bot, BotFallbackHold } from '../core/bot-record-schemas'

/** Past this many, holds no chat needs are forgotten; a chat still held never loses its own. */
const BOT_FALLBACK_HOLDS_BEFORE_FORGETTING = 200

export function withFallbackHold(
  holds: readonly BotFallbackHold[] | undefined,
  hold: BotFallbackHold,
  chatDeleted: (sessionId: string) => boolean = () => false,
  chatAgent: (sessionId: string) => string | undefined = () => undefined
): BotFallbackHold[] {
  const kept = (holds ?? []).filter((saved) => saved.sessionId !== hold.sessionId)
  const excess = kept.length + 1 - BOT_FALLBACK_HOLDS_BEFORE_FORGETTING
  if (excess <= 0) {
    return [...kept, hold]
  }
  const deleted = kept.filter((saved) => chatDeleted(saved.sessionId))
  // A released chat still on its fallback agent needs its hold to follow the owner's new choice.
  const released = kept.filter(
    (saved) => saved.released && !deleted.includes(saved) && chatAgent(saved.sessionId) !== saved.to
  )
  const forgotten = new Set([...deleted, ...released].slice(0, excess))
  return [...kept.filter((saved) => !forgotten.has(saved)), hold]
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
