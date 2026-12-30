import {
  BotSchema,
  isValidBotAgent,
  type Bot,
  type BotAgent,
  type BotDiscordLink,
  type BotLarkLink,
  type BotPluginAccount,
  type BotLinearLink,
  type BotMember,
  type BotSlackLink,
  type BotTeamsLink,
  type BotTelegramLink
} from './bots/core/bot-record-schemas'
import { overOlderBuildLimits } from './bots/sharing/bot-older-build-support'
import { normalizeTelegramUsername } from './connector-bot-telegram-contract'

export {
  BOT_AGENTS,
  BOT_NEW_AGENT_PRIORITY,
  BotAgentSchema,
  BOT_NAME_MAX_LENGTH,
  BOT_HANDED_PAIRED_WORKSPACES_MAX,
  BOT_MAX_MEMBERS,
  BotNameSchema,
  NewBotNameSchema,
  BotMemberSchema,
  BotNotificationsSchema,
  BotSlackAppSchema,
  BotLinearSchema,
  BotGitHubSchema,
  BotDiscordServerSchema,
  BotTelegramBotSchema,
  BotLarkAppSchema,
  BOT_MAX_CONNECTOR_WORKSPACES,
  BOT_MAX_DISCORD_SERVERS,
  BOT_MAX_SKILL_PROJECTS,
  BotItemsStaleSchema,
  BOT_ITEMS_STALE_CHOICES,
  BotSchema,
  type BotAgent,
  type BotItemsStale,
  type BotMember,
  type BotNotifications,
  type BotSlackApp,
  type BotLinear,
  type BotDiscordServer,
  type BotLarkApp,
  type Bot,
  type BotSlackLink,
  type BotLinearLink,
  type BotDiscordLink,
  type BotTeamsLink,
  type BotTelegramLink,
  type BotLarkLink,
  type BotPluginAccount
} from './bots/core/bot-record-schemas'

export function isBotAgent(agent: string): agent is BotAgent {
  return isValidBotAgent(agent)
}

/** Memory upkeep runs tool-free, so every bot agent runs it; Look around is `lookAroundSupported`. */
export function tidyUpSupported(agent: string): boolean {
  return isBotAgent(agent)
}

const UNNAMED_BOT_NAME = 'New bot'

/** `requested`, or with none "New bot", else the first free "New bot 2", "New bot 3"… among `bots`. */
export function newBotName(requested: string, bots: readonly { name: string }[]): string {
  if (requested.trim()) {
    return requested.trim()
  }
  const used = new Set(bots.map((bot) => bot.name.toLowerCase()))
  let name = UNNAMED_BOT_NAME
  for (let n = 2; used.has(name.toLowerCase()); n += 1) {
    name = `${UNNAMED_BOT_NAME} ${n}`
  }
  return name
}

/** Every Slack workspace the bot is in, first one first. */
export function botSlackApps(bot: Pick<Bot, 'slack' | 'slackApps'>): BotSlackLink[] {
  return bot.slackApps ?? (bot.slack ? [bot.slack] : [])
}

/** Every Linear workspace the bot takes requests in, first one first. */
export function botLinearWorkspaces(
  bot: Pick<Bot, 'linear' | 'linearWorkspaces'>
): BotLinearLink[] {
  return bot.linearWorkspaces ?? (bot.linear ? [bot.linear] : [])
}

/** Connected Discord servers, in saved order. */
export function botDiscordServers(bot: Pick<Bot, 'discordServers'>): BotDiscordLink[] {
  return bot.discordServers ?? []
}

/** Microsoft companies the bot's Teams app is in or being set up in, in saved order. */
export function botTeamsCompanies(bot: Pick<Bot, 'teamsCompanies'>): BotTeamsLink[] {
  return bot.teamsCompanies ?? []
}

/** Connected local Telegram bots, in saved order. */
export function botTelegramBots(bot: Pick<Bot, 'telegramBots'>): BotTelegramLink[] {
  return bot.telegramBots ?? []
}

export function savedLarkGroupSettings(
  bot: Pick<Bot, 'larkApps'>,
  app: Pick<BotLarkLink, 'appId' | 'region'>
) {
  const previous = bot.larkApps?.find(
    (entry) => entry.appId === app.appId && entry.region === app.region
  )
  return {
    ...(previous?.groupDefaults ? { groupDefaults: previous.groupDefaults } : {}),
    ...(previous?.groupRules ? { groupRules: previous.groupRules } : {})
  }
}

export function effectiveLarkGroupSettings(app: BotLarkLink | undefined, chatId?: string) {
  const rule = chatId ? app?.groupRules?.find((item) => item.chatId === chatId) : undefined
  return {
    allText: rule?.allText ?? app?.groupDefaults?.allText ?? false
  }
}

/** Connected local Feishu/Lark apps, in saved order. */
export function botLarkApps(bot: Pick<Bot, 'larkApps'>): BotLarkLink[] {
  return bot.larkApps ?? []
}

/** Accounts of chat apps that plugins connect, in saved order. */
export function botPluginAccounts(bot: Partial<Pick<Bot, 'pluginAccounts'>>): BotPluginAccount[] {
  return bot.pluginAccounts ?? []
}

/** "@name" for a linked Telegram bot. */
export function botTelegramHandle(tg: Pick<BotTelegramLink, 'botUsername'>): string {
  return `@${normalizeTelegramUsername(tg.botUsername)}`
}

/** The service a Feishu/Lark app belongs to, by its region. */
export function botLarkServiceName(app: Pick<BotLarkLink, 'region'>): 'Feishu' | 'Lark' {
  return app.region === 'feishu' ? 'Feishu' : 'Lark'
}

/** Whether any cloud connector is attached: Slack, Linear, GitHub, Discord, or Teams. */
export function botHasConnector(
  bot: Pick<
    Bot,
    | 'slack'
    | 'slackApps'
    | 'linear'
    | 'linearWorkspaces'
    | 'github'
    | 'discordServers'
    | 'teamsCompanies'
  >
): boolean {
  return (
    botSlackApps(bot).length > 0 ||
    botLinearWorkspaces(bot).length > 0 ||
    bot.github !== null ||
    botDiscordServers(bot).length > 0 ||
    botTeamsCompanies(bot).length > 0
  )
}

/** Every Bot field that connects an app able to wake the bot from outside Orca. */
export const BOT_WAKE_CONNECTION_FIELDS = [
  'slack',
  'slackApps',
  'linear',
  'linearWorkspaces',
  'github',
  'discordServers',
  'teamsCompanies',
  'telegramBots',
  'larkApps',
  'pluginAccounts'
] as const satisfies readonly (keyof Bot)[]

export type BotWakeConnectionField = (typeof BOT_WAKE_CONNECTION_FIELDS)[number]
export type BotWakeConnectionOwner = Partial<Pick<Bot, BotWakeConnectionField>>

/** Whether the bot has any app connection (cloud or local) that can wake it from outside Orca. */
export function botHasWakeConnection(bot: BotWakeConnectionOwner): boolean {
  return (
    botSlackApps({ slack: bot.slack ?? null, slackApps: bot.slackApps }).length > 0 ||
    botLinearWorkspaces({ linear: bot.linear ?? null, linearWorkspaces: bot.linearWorkspaces })
      .length > 0 ||
    (bot.github ?? null) !== null ||
    botDiscordServers({ discordServers: bot.discordServers }).length > 0 ||
    botTeamsCompanies({ teamsCompanies: bot.teamsCompanies }).length > 0 ||
    botTelegramBots({ telegramBots: bot.telegramBots }).length > 0 ||
    botLarkApps({ larkApps: bot.larkApps }).length > 0 ||
    botPluginAccounts(bot).length > 0
  )
}

/**
 * Slack people saved before workspaces, tagged with the bot's first Slack workspace, the only one
 * there was. Untouched without a Slack workspace (they show on a row of their own).
 */
export function withSlackMembersTagged<T extends Pick<Bot, 'members' | 'slack' | 'slackApps'>>(
  bot: T
): T {
  const first = botSlackApps(bot)[0]?.teamId
  return first === undefined ||
    !bot.members.some((member) => botMemberSource(member) === 'slack' && !member.workspaceId)
    ? bot
    : {
        ...bot,
        members: bot.members.map((member) =>
          botMemberSource(member) === 'slack' && !member.workspaceId
            ? { ...member, source: 'slack', workspaceId: first }
            : member
        )
      }
}

/** The Slack people allowed to ask the bot in one of its Slack workspaces. */
export function slackMembersOf(
  bot: Pick<Bot, 'slack' | 'slackApps'> & { members: readonly BotMember[] },
  /** None: every Slack member, as when its app was removed. */
  teamId?: string
): BotMember[] {
  if (teamId === undefined) {
    return botMembersFrom(bot.members, 'slack')
  }
  const first = botSlackApps(bot)[0]?.teamId
  return botMembersFrom(bot.members, 'slack').filter((member) =>
    member.workspaceId === undefined ? teamId === first : member.workspaceId === teamId
  )
}

export function botMemberSource(member: BotMember): string {
  return member.source ?? 'slack'
}

/** The people one connector's service lets ask the bot. */
export function botMembersFrom(members: readonly BotMember[], source: string): BotMember[] {
  return members.filter((member) => botMemberSource(member) === source)
}

/** One person on a connector's service, as Who can ask names them for removal. */
type BotMemberKey = Pick<BotMember, 'id' | 'workspaceId'> & { source: string }

export function botMemberKey(member: BotMember): BotMemberKey {
  return {
    id: member.id,
    source: botMemberSource(member),
    ...(member.workspaceId ? { workspaceId: member.workspaceId } : {})
  }
}

/** Everyone but that person; a key without a workspace matches them in every workspace of the service. */
export function withoutBotMember(members: readonly BotMember[], key: BotMemberKey): BotMember[] {
  return members.filter(
    (member) =>
      member.id !== key.id ||
      botMemberSource(member) !== key.source ||
      (key.workspaceId !== undefined && member.workspaceId !== key.workspaceId)
  )
}

/** The Linear people allowed to ask the bot in one Linear workspace. */
export function linearMembersOf(members: readonly BotMember[], workspaceId: string): BotMember[] {
  return botMembersFrom(members, 'linear').filter((member) => member.workspaceId === workspaceId)
}

/** Discord people and roles allowed in one Discord server. */
export function discordMembersOf(members: readonly BotMember[], guildId: string): BotMember[] {
  return botMembersFrom(members, 'discord').filter((member) => member.workspaceId === guildId)
}

/** Teams people allowed in one Microsoft company. */
export function teamsMembersOf(members: readonly BotMember[], companyId: string): BotMember[] {
  return botMembersFrom(members, 'teams').filter((member) => member.workspaceId === companyId)
}

/** Feishu/Lark people allowed in one connected app. */
export function larkMembersOf(members: readonly BotMember[], appId: string): BotMember[] {
  return botMembersFrom(members, 'lark').filter((member) => member.workspaceId === appId)
}

/**
 * GitHub people saved before orgs had rows, put in each org the bot is in now (`installationIds`,
 * less the removed ones), so an org added later starts with nobody and a removal is per org.
 */
export function withGitHubMembersTagged<T extends Pick<Bot, 'members' | 'github'>>(
  bot: T,
  installationIds: readonly string[]
): T {
  const removed = bot.github?.removedInstallationIds ?? []
  const orgs = installationIds.filter((id) => !removed.includes(id))
  const untagged = (member: BotMember) =>
    botMemberSource(member) === 'github' && member.workspaceId === undefined
  if (!bot.github || orgs.length === 0 || !bot.members.some(untagged)) {
    return bot
  }
  return {
    ...bot,
    members: bot.members.flatMap((member) =>
      untagged(member) ? orgs.map((workspaceId) => ({ ...member, workspaceId })) : [member]
    )
  }
}

/** The GitHub people allowed to ask the bot in one installation; one saved with none (not yet tagged), in every one. */
export function gitHubMembersOf(
  members: readonly BotMember[],
  /** None: every GitHub member, GitHub as a whole. */
  installationId?: string
): BotMember[] {
  if (installationId === undefined) {
    return botMembersFrom(members, 'github')
  }
  return botMembersFrom(members, 'github').filter(
    (member) => member.workspaceId === undefined || member.workspaceId === installationId
  )
}

/** Keep the original rows for share migration and preserve rejected data without exposing it as a Bot. */
export function partitionPersistedBots(
  records: readonly unknown[],
  retry: readonly unknown[]
): {
  bots: Bot[]
  shareRecords: unknown[]
  unreadable: unknown[]
} {
  const bots: Bot[] = []
  const shareRecords: unknown[] = []
  const unreadable: unknown[] = []
  const seen = new Set<string>()
  for (const source of [records, retry]) {
    const rows = source.map((candidate) => ({ candidate, parsed: BotSchema.safeParse(candidate) }))
    const withinLimits = new Set(
      rows.flatMap(({ parsed }) =>
        parsed.success && !overOlderBuildLimits(parsed.data) ? [parsed.data.id] : []
      )
    )
    for (const { candidate, parsed } of rows) {
      if (!parsed.success) {
        unreadable.push(candidate)
        continue
      }
      // Builds with the limits refused this copy, so it can hold people and shares removed since.
      if (withinLimits.has(parsed.data.id) && overOlderBuildLimits(parsed.data)) {
        continue
      }
      const duplicate = seen.has(parsed.data.id)
      // Old previews merged shares from duplicate live records, but a recovered copy must not grant access.
      if (!duplicate || source === records) {
        shareRecords.push(candidate)
      }
      if (!duplicate) {
        seen.add(parsed.data.id)
        bots.push(withSlackMembersTagged(parsed.data))
      }
    }
  }
  return { bots, shareRecords, unreadable }
}
