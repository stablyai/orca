import type { Bot } from '../../bot-types'

/** Linked to Slack, GitHub or Discord: the bots whose mascot is drawn as a synced icon. */
export function botHasSyncedConnector(
  bot: Pick<Bot, 'slack' | 'github' | 'discordServers'>
): boolean {
  return Boolean(bot.slack || bot.github || bot.discordServers?.length)
}
