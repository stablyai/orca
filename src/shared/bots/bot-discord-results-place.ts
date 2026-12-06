// A bot automation's results posted in a Discord channel: the ref the host saves for it, and whether
// the bot's record still lets it post there. Only a channel of a server the bot is in, and one its
// channel limits there allow, can take results; the cloud checks the same again when it posts.
import type { AutomationBotResultsTo } from '../automation-bot-target'
import type { Bot, BotDiscordGuild } from '../bot-types'

export type DiscordResultsChannel = { guildId: string; channelId: string }
export type DiscordResultsPlace = Extract<AutomationBotResultsTo, { discordChannel: string }>

const DISCORD_ID = String.raw`\d{1,20}`
const RESULTS_REF = new RegExp(`^discord:(${DISCORD_ID}):(${DISCORD_ID})$`)
// A channel's "Copy Link"; a message link has a third id and is not a channel.
const CHANNEL_LINK = new RegExp(
  `^https?://(?:(?:www|ptb|canary)\\.)?discord(?:app)?\\.com/channels/(${DISCORD_ID})/(${DISCORD_ID})/?(?:[?#].*)?$`,
  'i'
)

export const discordResultsRef = ({ guildId, channelId }: DiscordResultsChannel): string =>
  `discord:${guildId}:${channelId}`

/** A channel from its results ref or its Discord link; null for anything else. */
export function discordResultsChannelOf(value: string): DiscordResultsChannel | null {
  const text = value.trim()
  const found = RESULTS_REF.exec(text) ?? CHANNEL_LINK.exec(text)
  return found ? { guildId: found[1], channelId: found[2] } : null
}

/** The saved place's channel: by its ref, else by what was typed (a link). */
export function discordResultsChannelOfPlace(
  place: DiscordResultsPlace
): DiscordResultsChannel | null {
  return (
    (place.ref ? discordResultsChannelOf(place.ref) : null) ??
    discordResultsChannelOf(place.discordChannel)
  )
}

/** What a person reads for the channel: its server, then its name. */
export const discordResultsLabel = (guildName: string, channelName: string): string =>
  `${guildName} › #${channelName}`

/**
 * - available: the bot is in the server and its channel limits there allow the channel.
 * - no_discord: the bot has no Discord bot now (removed, or never set up on this host).
 * - left_server: the bot is no longer in that server.
 * - channel_not_allowed: the server's channel limits no longer list it.
 */
export type DiscordResultsAvailability =
  | 'available'
  | 'no_discord'
  | 'left_server'
  | 'channel_not_allowed'

export function discordResultsGuild(
  bot: Pick<Bot, 'discord'>,
  channel: DiscordResultsChannel
): BotDiscordGuild | undefined {
  return bot.discord?.guilds.find((guild) => guild.guildId === channel.guildId)
}

export function discordResultsAvailability(
  bot: Pick<Bot, 'discord'>,
  channel: DiscordResultsChannel
): DiscordResultsAvailability {
  if (!bot.discord) {
    return 'no_discord'
  }
  const guild = discordResultsGuild(bot, channel)
  if (!guild) {
    return 'left_server'
  }
  return discordChannelAllowed(guild, channel.channelId) ? 'available' : 'channel_not_allowed'
}

/** No channel limits: any channel the bot can see. */
export function discordChannelAllowed(guild: BotDiscordGuild, channelId: string): boolean {
  const limits = guild.channels ?? []
  return limits.length === 0 || limits.some((channel) => channel.id === channelId)
}
