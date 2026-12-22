// Which bots are protected from deletion, also saved apart from their records (the profile's
// `botsProtected`, by bot id). A build that predates protection saves records back without the flag;
// it leaves a profile key it doesn't know as it was.
import type { Bot } from '../bot-types'
import { isRecord } from '../orcad-migration/orcad-migration-manifest-fields'

export type BotProtectionStore = Record<string, true>

/** The saved store without entries that aren't `true`; undefined when none are left. `onDropped` runs
 *  if anything was left out, so the caller can save the profile without it. */
export function readBotProtection(
  saved: unknown,
  onDropped: () => void
): BotProtectionStore | undefined {
  if (saved === undefined) {
    return undefined
  }
  const entries = isRecord(saved) ? Object.entries(saved) : []
  const kept = entries.filter((entry): entry is [string, true] => entry[1] === true)
  if (kept.length === 0 || kept.length < entries.length) {
    onDropped()
  }
  return kept.length > 0 ? Object.fromEntries(kept) : undefined
}

/** The loaded bot, protected again if an older build dropped the flag from its record. */
export function withKeptProtection(bot: Bot, store: BotProtectionStore | undefined): Bot {
  return bot.protected === undefined && store?.[bot.id] === true ? { ...bot, protected: true } : bot
}

/** The store to save with `bots`; `removedId` is a bot that no longer exists. Other ids stay: their
 *  records may be ones this build can't read. */
export function keepProtection(
  bots: readonly Bot[],
  store: BotProtectionStore | undefined,
  removedId?: string
): BotProtectionStore | undefined {
  const next = { ...store }
  if (removedId !== undefined) {
    delete next[removedId]
  }
  for (const bot of bots) {
    if (bot.protected) {
      next[bot.id] = true
    } else {
      delete next[bot.id]
    }
  }
  return Object.keys(next).length > 0 ? next : undefined
}
