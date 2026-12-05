// A Discord server in a bot's record (BotSchema's `discord`), and the limits the owner set there.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** Roles, and channels, a Discord server's limits name at most. */
export const BOT_MAX_DISCORD_LIMITS = 50

const DiscordNamed = lazyZodSchema(() => z.object({ id: z.string().min(1), name: z.string() }))

/** A Discord server the bot's own Discord bot is in, and its limits: holders of `roles` may ask it
 *  too, beside its people; `channels`, when any, are the only ones it answers in. */
export const BotDiscordGuildSchema = lazyZodSchema(() =>
  z.object({
    guildId: z.string().min(1),
    guildName: z.string(),
    roles: z.array(DiscordNamed).max(BOT_MAX_DISCORD_LIMITS).optional(),
    channels: z.array(DiscordNamed).max(BOT_MAX_DISCORD_LIMITS).optional()
  })
)

/** One server's new limits, as `bots.update` takes them: only the lists given change. */
export const BotDiscordGuildLimitsSchema = lazyZodSchema(() =>
  BotDiscordGuildSchema.pick({ guildId: true, roles: true, channels: true }).strict()
)

type BotDiscordGuild = z.infer<typeof BotDiscordGuildSchema>
export type BotDiscordGuildLimits = z.infer<typeof BotDiscordGuildLimitsSchema>

/** The servers with one server's limits changed. Applied to the list the host has now, so the other
 *  servers' limits and the servers themselves stay as stored; a server no longer listed is left out. */
export function withDiscordGuildLimits<T extends { guilds: BotDiscordGuild[] }>(
  discord: T,
  limits: BotDiscordGuildLimits
): T {
  const { guildId, roles, channels } = limits
  return {
    ...discord,
    guilds: discord.guilds.map((guild) =>
      guild.guildId === guildId
        ? {
            ...guild,
            ...(roles !== undefined ? { roles } : {}),
            ...(channels !== undefined ? { channels } : {})
          }
        : guild
    )
  }
}
