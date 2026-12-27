import type { Bot } from '../../bot-types'

/** Linked to Slack, GitHub, Discord or Teams: the bots whose mascot is drawn as a synced icon. */
export function botHasSyncedConnector(
  bot: Pick<Bot, 'slack' | 'github' | 'discordServers' | 'teamsCompanies'>
): boolean {
  return Boolean(
    bot.slack || bot.github || bot.discordServers?.length || bot.teamsCompanies?.length
  )
}
