// Mirror of cloud/packages/connector-contract/src/discord-messages.ts for the desktop side.
import * as z from 'zod'
import { lazyZodSchema } from './schema/lazy-zod-schema'

/** Global workspace id for linked Discord accounts, DMs, and global default routing. */
export const DISCORD_WORKSPACE = 'discord.com' as const

/** Discord numeric snowflake id (user, server, channel, role). */
export const DISCORD_SNOWFLAKE_PATTERN = /^\d{17,20}$/

/** User id ("123...") or role id ("&123...") inside sharedAppWorkspaces[].members. */
export const DISCORD_MEMBER_PATTERN = /^&?\d{17,20}$/

/** Role entry ("&123...") inside sharedAppWorkspaces[].members and BotMember.id. */
export const DISCORD_ROLE_MEMBER_PATTERN = /^&\d{17,20}$/

/** The desktop's own code for a cloud with Discord off (every Discord route answers 404). */
export const BOT_DISCORD_OFF = 'discord_off'

/** The desktop's own code for HTTP 409 on guild disconnect: another computer on this account still uses it. */
export const BOT_DISCORD_GUILD_IN_USE = 'discord_guild_in_use'

const DiscordSnowflake = lazyZodSchema(() => z.string().regex(DISCORD_SNOWFLAKE_PATTERN))
const DiscordRoleMember = lazyZodSchema(() => z.string().regex(DISCORD_ROLE_MEMBER_PATTERN))
const EpochMs = lazyZodSchema(() => z.number().int().nonnegative())

function tolerantArray<T extends z.ZodTypeAny>(item: T) {
  return z.array(z.unknown()).transform((items): z.infer<T>[] =>
    items.flatMap((entry) => {
      const parsed = item.safeParse(entry)
      return parsed.success ? [parsed.data] : []
    })
  )
}

export const ConnectorDiscordInstallResponse = lazyZodSchema(() =>
  z.object({
    authorizeUrl: z.string().url(),
    expiresAt: EpochMs
  })
)
export type ConnectorDiscordInstallResponse = z.infer<typeof ConnectorDiscordInstallResponse>

export const ConnectorDiscordUser = lazyZodSchema(() =>
  z.object({
    userId: DiscordSnowflake,
    username: z.string().min(1),
    displayName: z.string(),
    defaultBotId: z.string().nullable().optional()
  })
)
export type ConnectorDiscordUser = z.infer<typeof ConnectorDiscordUser>

export const ConnectorDiscordGuild = lazyZodSchema(() =>
  z.object({
    guildId: DiscordSnowflake,
    name: z.string(),
    installed: z.boolean(),
    joined: z.boolean(),
    defaultBotId: z.string().nullable(),
    defaultBotByUserId: z.record(DiscordSnowflake, z.string().nullable()).optional(),
    connectedAt: EpochMs.nullable()
  })
)
export type ConnectorDiscordGuild = z.infer<typeof ConnectorDiscordGuild>

export const ConnectorDiscordState = lazyZodSchema(() =>
  z.object({
    allowed: z.boolean(),
    canInstall: z.boolean(),
    accounts: tolerantArray(ConnectorDiscordUser),
    defaultBotId: z.string().nullable(),
    guilds: tolerantArray(ConnectorDiscordGuild)
  })
)
export type ConnectorDiscordState = z.infer<typeof ConnectorDiscordState>

export const ConnectorDiscordGuildListEntry = lazyZodSchema(() =>
  z.object({
    guildId: DiscordSnowflake,
    name: z.string(),
    joined: z.boolean()
  })
)
export type ConnectorDiscordGuildListEntry = z.infer<typeof ConnectorDiscordGuildListEntry>

export const ConnectorDiscordGuildsResponse = lazyZodSchema(() =>
  z.object({
    guilds: tolerantArray(ConnectorDiscordGuildListEntry)
  })
)
export type ConnectorDiscordGuildsResponse = z.infer<typeof ConnectorDiscordGuildsResponse>

export const ConnectorDiscordJoinGuildResponse = lazyZodSchema(() =>
  z.object({
    guild: ConnectorDiscordGuild
  })
)
export type ConnectorDiscordJoinGuildResponse = z.infer<typeof ConnectorDiscordJoinGuildResponse>

export const ConnectorDiscordRole = lazyZodSchema(() =>
  z.object({
    id: DiscordRoleMember,
    name: z.string().min(1),
    color: z.number().int().min(0).max(0xffffff),
    position: z.number().int()
  })
)
export type ConnectorDiscordRole = z.infer<typeof ConnectorDiscordRole>

export const ConnectorDiscordSeenPerson = lazyZodSchema(() =>
  z.object({
    id: DiscordSnowflake,
    name: z.string(),
    handle: z.string(),
    avatarUrl: z.string().url().max(2048).optional(),
    lastSeenAt: EpochMs
  })
)
export type ConnectorDiscordSeenPerson = z.infer<typeof ConnectorDiscordSeenPerson>

export const ConnectorDiscordPeopleResponse = lazyZodSchema(() =>
  z.object({
    roles: tolerantArray(ConnectorDiscordRole),
    people: tolerantArray(ConnectorDiscordSeenPerson),
    complete: z.boolean()
  })
)
export type ConnectorDiscordPeopleResponse = z.infer<typeof ConnectorDiscordPeopleResponse>

export const ConnectorDiscordDisconnectResponse = lazyZodSchema(() =>
  z.object({
    leftGuild: z.boolean()
  })
)
export type ConnectorDiscordDisconnectResponse = z.infer<typeof ConnectorDiscordDisconnectResponse>

/** Global default id for a linked Discord user (tolerates clouds sending only top-level defaultBotId). */
export function discordGlobalDefaultBot(
  state: ConnectorDiscordState,
  userId?: string
): string | null {
  if (userId) {
    const account = state.accounts.find((entry) => entry.userId === userId)
    if (account) {
      return account.defaultBotId !== undefined ? account.defaultBotId : state.defaultBotId
    }
    return state.defaultBotId
  }
  const first = state.accounts[0]
  return first && first.defaultBotId !== undefined ? first.defaultBotId : state.defaultBotId
}

/** Per-server default id for a linked Discord user (falls back to top-level defaultBotId). */
export function discordGuildDefaultBot(
  guild: ConnectorDiscordGuild,
  userId?: string
): string | null {
  if (userId && guild.defaultBotByUserId && userId in guild.defaultBotByUserId) {
    return guild.defaultBotByUserId[userId] ?? null
  }
  return guild.defaultBotId
}
