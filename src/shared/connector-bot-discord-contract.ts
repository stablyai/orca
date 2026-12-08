// Mirror of cloud/packages/connector-contract/src/discord-messages.ts for the desktop side.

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
