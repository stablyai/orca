// The chat and messenger rows of a bot's connector list: Slack workspaces, Linear, Discord,
// Telegram, Lark and WeChat iLink, in the order both sides draw them.
import {
  botDiscordServers,
  botLarkApps,
  botLinearWorkspaces,
  botMembersFrom,
  botSlackApps,
  botTelegramBots,
  botWechatBots,
  type Bot,
  type BotDiscordServer,
  type BotLarkApp,
  type BotLinear,
  type BotTelegramLink,
  type BotWechatLink
} from '../bot-types'
import type { BotConnectorTitleParts } from './bot-connector-titles'

/** A row the chat builders add; its title is filled in by the caller that owns the list. */
export type ChatEntryRow =
  | {
      kind: 'slack'
      key: string
      needsOwner: boolean
      /** None: its app was removed, but its Slack people remain. */ teamId?: string
      /** Its app is installed but needs Slack's update, not a sign-in. */ updateNeeded?: true
    }
  | { kind: 'linear'; key: string; needsOwner: boolean; linear: BotLinear }
  | { kind: 'discord'; key: string; needsOwner: boolean; discord: BotDiscordServer }
  | { kind: 'telegram'; key: string; needsOwner: boolean; telegram: BotTelegramLink }
  | { kind: 'lark'; key: string; needsOwner: boolean; lark: BotLarkApp }
  | { kind: 'wechat'; key: string; needsOwner: boolean; wechat: BotWechatLink }

/** What the chat rows need of the bot's record and each side's reads. */
export type ChatBot = Pick<
  Bot,
  | 'slack'
  | 'slackApps'
  | 'linear'
  | 'linearWorkspaces'
  | 'discordServers'
  | 'telegramBots'
  | 'larkApps'
  | 'wechatBots'
  | 'members'
>

/** The chat rows, in the order both sides draw them. */
export function addChatEntries(
  bot: ChatBot,
  facts: {
    slack: (teamId: string) => {
      workspace: string | null
      needsOwner: boolean
      updateNeeded: boolean
    }
    linearNeedsOwner: (workspace: BotLinear) => boolean
    discordNeedsOwner?: (server: BotDiscordServer) => boolean
    telegramNeedsOwner?: (tg: BotTelegramLink) => boolean
    larkNeedsOwner?: (app: BotLarkApp) => boolean
    wechatNeedsOwner?: (wx: BotWechatLink) => boolean
  },
  add: (entry: ChatEntryRow, title: Omit<BotConnectorTitleParts, 'key'>) => void
): void {
  const slackApps = botSlackApps(bot)
  for (const app of slackApps) {
    const face = facts.slack(app.teamId)
    add(
      {
        kind: 'slack',
        key: `slack:${app.teamId}`,
        teamId: app.teamId,
        needsOwner: face.needsOwner,
        ...(face.updateNeeded ? { updateNeeded: true as const } : {})
      },
      { service: 'Slack', place: face.workspace }
    )
  }
  // People added in Slack stay listed even after the app is removed, so they can be removed too.
  if (slackApps.length === 0 && botMembersFrom(bot.members, 'slack').length > 0) {
    add({ kind: 'slack', key: 'slack', needsOwner: false }, { service: 'Slack' })
  }
  for (const workspace of botLinearWorkspaces(bot)) {
    add(
      {
        kind: 'linear',
        key: `linear:${workspace.workspaceId}`,
        linear: workspace,
        needsOwner: facts.linearNeedsOwner(workspace)
      },
      { service: 'Linear', place: workspace.workspaceName }
    )
  }
  for (const server of botDiscordServers(bot)) {
    add(
      {
        kind: 'discord',
        key: `discord:${server.guildId}`,
        discord: server,
        needsOwner: facts.discordNeedsOwner?.(server) ?? false
      },
      { service: 'Discord', place: server.guildName }
    )
  }
  for (const tg of botTelegramBots(bot)) {
    add(
      {
        kind: 'telegram',
        key: `telegram:${tg.telegramBotId}`,
        telegram: tg,
        needsOwner: facts.telegramNeedsOwner?.(tg) ?? false
      },
      { service: 'Telegram', place: `@${tg.botUsername.replace(/^@+/, '')}` }
    )
  }
  for (const app of botLarkApps(bot)) {
    add(
      {
        kind: 'lark',
        key: `lark:${app.appId}`,
        lark: app,
        needsOwner: facts.larkNeedsOwner?.(app) ?? false
      },
      {
        service: app.region === 'feishu' ? 'Feishu' : 'Lark',
        place: app.tenantName ?? null,
        hints: [app.botName, app.appId]
      }
    )
  }
  for (const wx of botWechatBots(bot)) {
    add(
      {
        kind: 'wechat',
        key: `wechat:${wx.wechatBotId}`,
        wechat: wx,
        needsOwner: facts.wechatNeedsOwner?.(wx) ?? false
      },
      { service: 'WeChat', place: wx.ownerName ?? wx.ownerUserId }
    )
  }
}
