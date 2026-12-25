// The Slack workspaces a bot's setup can reuse: those its host's other bots are in, for the desktop and the phone.
import { botMembersFrom, botSlackApps, type Bot } from '../../bot-types'

type SlackTeamsBot = Pick<Bot, 'id' | 'slack' | 'slackApps'> & { updatedAt?: number }

/** Workspaces other bots on this computer are in that this bot is not, most recent first. */
export function otherSlackTeams(
  bots: readonly SlackTeamsBot[],
  bot: Pick<SlackTeamsBot, 'slack' | 'slackApps'> & { id?: string }
): string[] {
  const own = new Set(botSlackApps(bot).map((app) => app.teamId))
  const others = bots
    .filter((entry) => entry.id !== bot.id)
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
  return [
    ...new Set(others.flatMap((entry) => botSlackApps(entry).map((app) => app.teamId)))
  ].filter((teamId) => !own.has(teamId))
}

/** Connectors' Slack rows: the workspaces a bot is in or waits in, and whether people are left from
 *  a removed app that no such row shows. */
export function slackRows(bot: Pick<Bot, 'slack' | 'slackApps' | 'slackPending' | 'members'>): {
  teamIds: string[]
  peopleOnly: boolean
} {
  const { slackPending: pending } = bot
  const teamIds = botSlackApps(bot).map((app) => app.teamId)
  return {
    teamIds: [...new Set([...teamIds, ...(pending ? [pending] : [])])],
    peopleOnly:
      teamIds.length === 0 &&
      botMembersFrom(bot.members, 'slack').some(
        ({ workspaceId }) => workspaceId === undefined || workspaceId !== pending
      )
  }
}
