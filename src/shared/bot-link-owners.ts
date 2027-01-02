import {
  botDiscordServers,
  botLarkApps,
  botLinearWorkspaces,
  botSlackApps,
  botTeamsCompanies,
  botTelegramBots,
  type Bot,
  type BotDiscordLink,
  type BotLarkLink,
  type BotLinearLink,
  type BotSlackLink,
  type BotTeamsLink,
  type BotTelegramLink
} from './bot-types'

/** A link keeps the account it was made under; a new one takes the account signed in now. */
export function stampBotLinkOwners(
  previous: Bot,
  next: Bot,
  accountUserId: () => string | null
): Bot {
  const stamp = <T extends { ownerUserId?: string }>(link: T, was: T | undefined): T => {
    const ownerUserId = link.ownerUserId ?? was?.ownerUserId ?? accountUserId()
    return ownerUserId ? { ...link, ownerUserId } : link
  }
  const slackApps = botSlackApps(next).map((link): BotSlackLink => {
    const was = botSlackApps(previous).find((entry) => entry.teamId === link.teamId)
    return stamp(link, was)
  })
  const linearWorkspaces = botLinearWorkspaces(next).map((link): BotLinearLink => {
    const was = botLinearWorkspaces(previous).find(
      (entry) => entry.workspaceId === link.workspaceId
    )
    return stamp(link, was)
  })
  const discordServers = botDiscordServers(next).map((link): BotDiscordLink => {
    const was = botDiscordServers(previous).find((entry) => entry.guildId === link.guildId)
    return stamp(link, was)
  })
  const teamsCompanies = botTeamsCompanies(next).map((link): BotTeamsLink => {
    const was = botTeamsCompanies(previous).find((entry) => entry.companyId === link.companyId)
    return stamp(link, was)
  })
  const telegramBots = botTelegramBots(next).map((link): BotTelegramLink => {
    const was = botTelegramBots(previous).find(
      (entry) => entry.telegramBotId === link.telegramBotId
    )
    return stamp(link, was)
  })
  const larkApps = botLarkApps(next).map((link): BotLarkLink => {
    const was = botLarkApps(previous).find((entry) => entry.appId === link.appId)
    return stamp(link, was)
  })
  return {
    ...next,
    ...(next.slackApps ? { slackApps } : {}),
    slack: slackApps[0] ?? null,
    ...(next.linearWorkspaces ? { linearWorkspaces } : {}),
    linear: linearWorkspaces[0] ?? null,
    ...(next.discordServers ? { discordServers } : {}),
    ...(next.teamsCompanies ? { teamsCompanies } : {}),
    ...(next.telegramBots ? { telegramBots } : {}),
    ...(next.larkApps ? { larkApps } : {}),
    github: next.github ? stamp(next.github, previous.github ?? undefined) : null
  }
}

/** The bot with all its links held by `ownerUserId`, as when it gets a new owner. */
export function withBotLinkOwner(bot: Bot, ownerUserId: string): Bot {
  const held = <T extends object>(link: T) => ({ ...link, ownerUserId })
  return {
    ...bot,
    ...(bot.slack ? { slack: held(bot.slack) } : {}),
    ...(bot.slackApps ? { slackApps: bot.slackApps.map(held) } : {}),
    ...(bot.linear ? { linear: held(bot.linear) } : {}),
    ...(bot.linearWorkspaces ? { linearWorkspaces: bot.linearWorkspaces.map(held) } : {}),
    ...(bot.discordServers ? { discordServers: bot.discordServers.map(held) } : {}),
    ...(bot.teamsCompanies ? { teamsCompanies: bot.teamsCompanies.map(held) } : {}),
    ...(bot.telegramBots ? { telegramBots: bot.telegramBots.map(held) } : {}),
    ...(bot.larkApps ? { larkApps: bot.larkApps.map(held) } : {}),
    ...(bot.github ? { github: held(bot.github) } : {})
  }
}

/** The accounts this bot's Orca Cloud links were made under; null stands for one with no recorded owner.
 * Telegram and Feishu/Lark links are left out: they run on this host and need no account. */
export function botLinkOwners(bot: Bot): (string | null)[] {
  return [
    ...botSlackApps(bot),
    ...botLinearWorkspaces(bot),
    ...botDiscordServers(bot),
    ...botTeamsCompanies(bot),
    ...(bot.github ? [bot.github] : [])
  ].map((link) => link.ownerUserId ?? null)
}
