// `bots.slack.*`, `bots.linear.*`, `bots.github.*`, `bots.links.*` and `bots.connect.*`: a host's Slack, Linear and
// GitHub setup, run as that host's own Orca account for whichever client asks.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  SLACK_CONFIG_REFRESH_TOKEN_MAX_LENGTH,
  SLACK_CONFIG_REFRESH_TOKEN_PREFIX
} from '../connector-bot-slack-contract'
import { GITHUB_ID_PATTERN, GITHUB_LOGIN_PATTERN } from '../connector-bot-github-contract'
import { DISCORD_SNOWFLAKE_PATTERN } from '../connector-bot-discord-contract'
import { TELEGRAM_NUMERIC_ID_PATTERN } from '../connector-bot-telegram-contract'
import { LarkRegionSchema } from '../connector-bot-lark-contract'
import {
  WECOM_BOT_ID_PATTERN,
  WECOM_SECRET_MAX_LENGTH,
  WECOM_SECRET_MIN_LENGTH
} from '../connector-bot-wecom-contract'
import { CONNECTOR_CONNECT_SOURCES } from '../connectors/connector-cloud-contract'
import { CONNECTOR_LINK_SOURCES } from '../connectors/connector-links-contract'

const Id = lazyZodSchema(() => z.string().min(1).max(256))
const Query = lazyZodSchema(() => z.string().max(200))

export const BotSlackGrant = lazyZodSchema(() =>
  z.object({
    refreshToken: z
      .string()
      .trim()
      .startsWith(SLACK_CONFIG_REFRESH_TOKEN_PREFIX)
      .max(SLACK_CONFIG_REFRESH_TOKEN_MAX_LENGTH)
  })
)
export const BotSlackTeam = lazyZodSchema(() => z.object({ teamId: Id }))
/** Without a team, the bot's first workspace (remove: every workspace). */
export const BotSlackBot = lazyZodSchema(() => z.object({ botId: Id, teamId: Id.optional() }))
export const BotSlackSetUp = lazyZodSchema(() => z.object({ botId: Id, teamId: Id }))
export const BOT_SLACK_SET_UP_APP_FOR_ACCOUNT_METHOD = 'bots.slack.setUpAppForAccount'
export const BotSlackSetUpForAccount = lazyZodSchema(() =>
  z.object({ botId: Id, teamId: Id, expectedAccountId: Id })
)
export const BotSlackMembers = lazyZodSchema(() =>
  z.object({ botId: Id, query: Query, teamId: Id.optional() })
)
/** What messages typed at the bot's computer post as; `setupState` is the after-install pick's. */
export const BotSlackPostAs = lazyZodSchema(() =>
  z.union([
    z.object({
      botId: Id,
      teamId: Id,
      postAs: z.enum(['person', 'computer']),
      setupState: Id.optional()
    }),
    z.object({ botId: Id, teamId: Id, cancel: z.literal(true) })
  ])
)

export const BotLinearWorkspace = lazyZodSchema(() => z.object({ workspaceId: Id }))
export const BotLinearMembers = lazyZodSchema(() => z.object({ workspaceId: Id, query: Query }))
export const BotLinearDefaultBot = lazyZodSchema(() =>
  z.object({ workspaceId: Id, botId: Id.nullable() })
)

export const BotGitHubUsers = lazyZodSchema(() => z.object({ query: Query }))
/** `userId`: one of the account's linked GitHub users; none is the first (an older cloud has one). */
const GitHubUserId = lazyZodSchema(() => z.string().regex(GITHUB_ID_PATTERN).optional())
export const BotGitHubDefaultBot = lazyZodSchema(() =>
  z.object({ botId: Id.nullable(), userId: GitHubUserId })
)
export const BotGitHubUnlink = lazyZodSchema(() => z.object({ userId: GitHubUserId }))

const DiscordSnowflake = lazyZodSchema(() => z.string().regex(DISCORD_SNOWFLAKE_PATTERN))
export const BotDiscordGuild = lazyZodSchema(() => z.object({ guildId: DiscordSnowflake }))
export const BotDiscordUnlink = lazyZodSchema(() => z.object({ userId: DiscordSnowflake }))
export const BotDiscordPeople = lazyZodSchema(() =>
  z.object({ guildId: DiscordSnowflake, query: Query })
)
export const BotDiscordDefaultBot = lazyZodSchema(() =>
  z.object({
    botId: Id.nullable(),
    guildId: DiscordSnowflake.optional(),
    userId: DiscordSnowflake.optional()
  })
)

export const BotLarkStartQr = lazyZodSchema(() => z.object({ botId: Id, region: LarkRegionSchema }))
export const BotLarkQrSession = lazyZodSchema(() => z.object({ sessionId: Id }))
export const BotLarkConnectManual = lazyZodSchema(() =>
  z.object({
    botId: Id,
    region: LarkRegionSchema,
    appId: z.string().trim().min(1).max(128),
    appSecret: z.string().trim().min(1).max(256),
    /** Update an existing app's secret in place; must match appId and its saved region. */
    replaceAppId: z.string().trim().min(1).max(128).optional()
  })
)
export const BotLarkAppId = lazyZodSchema(() => z.object({ appId: Id }))
export const BotLarkPeople = lazyZodSchema(() => z.object({ appId: Id, query: Query }))
export const BotLarkDisconnect = lazyZodSchema(() => z.object({ botId: Id, appId: Id }))

const Source = lazyZodSchema(() => z.enum(CONNECTOR_CONNECT_SOURCES))
/** `switchAccount` is "Not you?", which lets the person pick another account. `addAccess` (GitHub):
 *  the trip adds access, for `workspace` if named; a host that has it answers `addAccess: true`. */
export const ConnectorConnectStart = lazyZodSchema(() =>
  z.object({
    source: Source,
    switchAccount: z.boolean(),
    addAccess: z
      .object({ workspace: z.string().regex(GITHUB_LOGIN_PATTERN).optional() })
      .optional(),
    /** The asking device opens the page in its own browser and brings "Open Orca"'s link back here. */
    returnTo: z.literal('client').optional()
  })
)
export const ConnectorConnectWait = lazyZodSchema(() => z.object({ tripId: z.uuid() }))
export const ConnectorConnectCancel = lazyZodSchema(() => z.object({ source: Source }))
/** The "Open Orca" fallback's result, from orca://<source>/link; the host checks its shape. */
export const ConnectorConnectRedeemParams = lazyZodSchema(() =>
  z.object({
    source: Source,
    result: z.string().max(512)
  })
)

/** One of the host account's linked Slack, GitHub or Linear people. */
export const BotLinkedAccount = lazyZodSchema(() =>
  z.object({
    source: z.enum(CONNECTOR_LINK_SOURCES),
    workspaceId: Id,
    userId: Id
  })
)

const TelegramNumericId = lazyZodSchema(() => z.string().regex(TELEGRAM_NUMERIC_ID_PATTERN))
/** Bounded JPEG profile photo for new one-tap Telegram creation (fits paired 1 MB RPC frame). */
export const TELEGRAM_INITIAL_PHOTO_MAX_BYTES = 512 * 1024
export const TELEGRAM_INITIAL_PHOTO_MAX_BASE64_CHARS =
  Math.ceil(TELEGRAM_INITIAL_PHOTO_MAX_BYTES / 3) * 4

/** `replaceTelegramBotId`: Reconnect; that link and its people move to the new bot once it pairs. */
export const BotTelegramStartPairing = lazyZodSchema(() =>
  z.object({
    botId: Id,
    replaceTelegramBotId: TelegramNumericId.optional(),
    profilePhotoJpeg: z.string().min(1).max(TELEGRAM_INITIAL_PHOTO_MAX_BASE64_CHARS).optional()
  })
)
/** A pasted @BotFather token; it goes only to Telegram and this host's own credential store. */
export const BotTelegramConnectToken = lazyZodSchema(() =>
  z.object({
    botId: Id,
    token: z.string().trim().min(1).max(200),
    replaceTelegramBotId: TelegramNumericId.optional()
  })
)
export const BotTelegramPairingId = lazyZodSchema(() => z.object({ pairingId: Id }))
export const BotTelegramId = lazyZodSchema(() => z.object({ telegramBotId: TelegramNumericId }))
export const BotTelegramPeople = lazyZodSchema(() =>
  z.object({ telegramBotId: TelegramNumericId, query: Query })
)
export const BotTelegramDisconnect = lazyZodSchema(() =>
  z.object({ botId: Id, telegramBotId: TelegramNumericId })
)

const WeComBotId = lazyZodSchema(() => z.string().trim().regex(WECOM_BOT_ID_PATTERN))
/** The long-connection Secret, pasted from the admin console; it never leaves this host. */
const WeComSecret = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .min(WECOM_SECRET_MIN_LENGTH)
    .max(WECOM_SECRET_MAX_LENGTH)
    .refine((value) => !/\s/.test(value))
)

/** BotID + Secret of one WeCom AI bot, as the admin console shows them. */
export const BotWeComConnect = lazyZodSchema(() =>
  z.object({
    botId: Id,
    wecomBotId: WeComBotId,
    secret: WeComSecret,
    /** Replacing a saved bot: the BotID it replaces, which must match the new one. */
    replaceWecomBotId: WeComBotId.optional()
  })
)
export const BotWeComBot = lazyZodSchema(() => z.object({ botId: Id, wecomBotId: WeComBotId }))

export const BotIMessageSetup = lazyZodSchema(() =>
  z.discriminatedUnion('action', [
    z.object({ action: z.literal('state') }),
    z.object({
      action: z.literal('manage'),
      botId: Id,
      generation: Id,
      operation: z.enum(['pause', 'resume', 'remove', 'open', 'allow', 'refresh', 'diagnostics'])
    }),
    z.object({ botId: Id, action: z.literal('check') }),
    z.object({ botId: Id, action: z.literal('allow') }),
    z.object({ botId: Id, action: z.literal('connect'), login: Id, owner: Id.optional() }),
    z.object({ botId: Id, action: z.literal('poll'), token: Id }),
    z.object({ botId: Id, action: z.literal('cancel'), token: Id }),
    z.object({ botId: Id, action: z.literal('disconnect') })
  ])
)
export type IMessageManagement = Extract<z.infer<typeof BotIMessageSetup>, { action: 'manage' }>
export type IMessageAction = Exclude<
  z.infer<typeof BotIMessageSetup>,
  { action: 'state' | 'manage' }
>
