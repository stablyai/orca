import {
  botDingTalkApps,
  botDiscordServers,
  botLarkApps,
  botLinearWorkspaces,
  botSlackApps,
  botTelegramBots,
  type Bot,
  type BotDingTalkLink,
  type BotDiscordLink,
  type BotLarkLink,
  type BotLinearLink,
  type BotSlackLink,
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
  const dingtalkApps = botDingTalkApps(next).map((link): BotDingTalkLink => {
    const was = botDingTalkApps(previous).find((entry) => entry.clientId === link.clientId)
    return stamp(link, was)
  })
  return {
    ...next,
    ...(next.slackApps ? { slackApps } : {}),
    slack: slackApps[0] ?? null,
    ...(next.linearWorkspaces ? { linearWorkspaces } : {}),
    linear: linearWorkspaces[0] ?? null,
    ...(next.discordServers ? { discordServers } : {}),
    ...(next.telegramBots ? { telegramBots } : {}),
    ...(next.larkApps ? { larkApps } : {}),
    ...(next.dingtalkApps ? { dingtalkApps } : {}),
    github: next.github ? stamp(next.github, previous.github ?? undefined) : null
  }
}

/** The accounts this bot's links were made under; null stands for a link with no recorded owner. */
export function botLinkOwners(bot: Bot): (string | null)[] {
  return [
    ...botSlackApps(bot),
    ...botLinearWorkspaces(bot),
    ...botDiscordServers(bot),
    ...botTelegramBots(bot),
    ...botLarkApps(bot),
    ...botDingTalkApps(bot),
    ...(bot.github ? [bot.github] : [])
  ].map((link) => link.ownerUserId ?? null)
}
