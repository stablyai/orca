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

const DiscordLimitChange = lazyZodSchema(() =>
  z
    .object({
      add: z.array(DiscordNamed).max(BOT_MAX_DISCORD_LIMITS).optional(),
      /** Ids taken off the list. */
      remove: z.array(z.string().min(1)).max(BOT_MAX_DISCORD_LIMITS).optional()
    })
    .strict()
)

/** One server's limits changed, as `bots.update` takes them: entries added to or taken off a list,
 *  so two edits of the same list made from the same view keep each other's change. */
export const BotDiscordGuildLimitsSchema = lazyZodSchema(() =>
  z
    .object({
      guildId: z.string().min(1),
      roles: DiscordLimitChange.optional(),
      channels: DiscordLimitChange.optional()
    })
    .strict()
)

type BotDiscordGuild = z.infer<typeof BotDiscordGuildSchema>
type DiscordLimit = z.infer<typeof DiscordNamed>
type DiscordLimitChange = z.infer<typeof DiscordLimitChange>
export type BotDiscordGuildLimits = z.infer<typeof BotDiscordGuildLimitsSchema>

/** Thrown, saving nothing, when an add would pass BOT_MAX_DISCORD_LIMITS (the record would not load). */
export const DISCORD_LIMITS_FULL = `A Discord server takes at most ${BOT_MAX_DISCORD_LIMITS} roles and ${BOT_MAX_DISCORD_LIMITS} channels.`

function changedList(
  listed: readonly DiscordLimit[] | undefined,
  change: DiscordLimitChange | undefined
): DiscordLimit[] | undefined {
  if (!change) {
    return listed ? [...listed] : undefined
  }
  const removed = new Set(change.remove ?? [])
  const next = (listed ?? []).filter((entry) => !removed.has(entry.id))
  for (const entry of change.add ?? []) {
    if (!next.some((other) => other.id === entry.id)) {
      next.push({ id: entry.id, name: entry.name })
    }
  }
  if (next.length > BOT_MAX_DISCORD_LIMITS) {
    throw new Error(DISCORD_LIMITS_FULL)
  }
  return next
}

/** The servers with one server's limits changed. Applied to the lists the host has now, so the other
 *  servers, the entries this change doesn't name and the servers themselves stay as stored; a server
 *  no longer listed is left out. */
export function withDiscordGuildLimits<T extends { guilds: BotDiscordGuild[] }>(
  discord: T,
  limits: BotDiscordGuildLimits
): T {
  return {
    ...discord,
    guilds: discord.guilds.map((guild) => {
      if (guild.guildId !== limits.guildId) {
        return guild
      }
      const roles = changedList(guild.roles, limits.roles)
      const channels = changedList(guild.channels, limits.channels)
      return {
        ...guild,
        ...(roles !== undefined ? { roles } : {}),
        ...(channels !== undefined ? { channels } : {})
      }
    })
  }
}
