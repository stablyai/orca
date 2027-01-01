// `bots.slack.*`, `bots.linear.*`, `bots.github.*`, `bots.links.*` and `bots.connect.*`: a host's Slack, Linear and
// GitHub setup, run as that host's own Orca account for whichever client asks.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  SLACK_CONFIG_REFRESH_TOKEN_MAX_LENGTH,
  SLACK_CONFIG_REFRESH_TOKEN_PREFIX
} from '../connector-bot-slack-contract'
import { GITHUB_ID_PATTERN, GITHUB_LOGIN_PATTERN } from '../connector-bot-github-contract'
import { GITHUB_REPOSITORY_PATTERN } from '../bots/connectors/bot-github-sign-in'
import { DISCORD_SNOWFLAKE_PATTERN } from '../connector-bot-discord-contract'
import { TeamsId } from '../connector-bot-teams-contract'
import { TELEGRAM_NUMERIC_ID_PATTERN } from '../connector-bot-telegram-contract'
import { botMcpAppHost } from '../bots/connectors/bot-mcp-apps'
import { LarkRegionSchema } from '../connector-bot-lark-contract'
import {
  CONNECTOR_CONNECT_SOURCES,
  CONNECTOR_TRIP_SOURCES
} from '../connectors/connector-cloud-contract'
import { CONNECTOR_CONNECT_CODE_PATTERN } from '../connectors/connector-return-link-url'
import { CONNECTOR_LINK_SOURCES } from '../connectors/connector-links-contract'
import { isQualifiedPluginKey } from '../plugins/frames/plugin-tab-key'
import { pluginIdSchema } from '../plugins/manifest/plugin-manifest-fields'
import { PANEL_MESSAGE_MAX_BYTES } from '../plugins/frames/plugin-frame-bridge'
import { measureStructuredCloneMessage } from '../plugins/frames/plugin-panel-message-budget'
import {
  PLUGIN_PANEL_REQUEST_MAX_TIMEOUT_MS,
  pluginBridgeNameSchema
} from '../plugins/workers/plugin-panel-bridge-protocol'

const Id = lazyZodSchema(() => z.string().min(1).max(256))
const Query = lazyZodSchema(() => z.string().max(200))

/** `accountId`: `pluginAccountId`, whose parts are 512 characters at most and may be escaped. */
export const BotPluginAccountRef = lazyZodSchema(() =>
  z.object({ botId: Id, accountId: z.string().min(1).max(4096) })
)
const PluginLogin = lazyZodSchema(() =>
  z
    .record(z.string().max(64), z.string().max(8_192))
    .refine((login) => Object.keys(login).length <= 16)
)
/** The login goes only to the plugin and this host's own store. `accountId`: Reconnect. */
export const BotPluginConnect = lazyZodSchema(() =>
  z.object({
    botId: Id,
    pluginKey: Id,
    app: Id,
    login: PluginLogin,
    accountId: z.string().min(1).max(4096).optional(),
    /** The owner knows that every saved login goes when they cannot be read. */
    replaceUnreadable: z.literal(true).optional()
  })
)

export const BotPluginSignInRef = lazyZodSchema(() => z.object({ botId: Id, signIn: Id }))
/** `answer`: what was typed for the question with that id. */
export const BotPluginSignIn = lazyZodSchema(() =>
  BotPluginSignInRef.extend({ answer: z.object({ ask: Id, typed: PluginLogin }).optional() })
)

export const BotPluginPeople = lazyZodSchema(() => BotPluginAccountRef.extend({ query: Query }))

export const BotPluginPanelRequest = lazyZodSchema(() =>
  z.strictObject({
    pluginKey: Id.refine(isQualifiedPluginKey, 'invalid qualified plugin key'),
    contributionId: pluginIdSchema,
    callerId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{12}$/)
      .optional(),
    name: pluginBridgeNameSchema,
    input: z
      .unknown()
      .refine(
        (input) =>
          !measureStructuredCloneMessage(input, PANEL_MESSAGE_MAX_BYTES, {
            visitSharedReferences: true
          }).refusal
      )
      .pipe(z.json())
      .optional(),
    timeoutMs: z.number().int().min(1).max(PLUGIN_PANEL_REQUEST_MAX_TIMEOUT_MS).optional()
  })
)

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
/** `viaOrca`: the caller takes the answers of one approval for the whole workspace; `adminRequest`: and
 *  those about an admin's approval of this bot. An older host drops them. */
export const BotSlackSetUp = lazyZodSchema(() =>
  z.object({
    botId: Id,
    teamId: Id,
    viaOrca: z.literal(true).optional(),
    adminRequest: z.enum(['offer', 'send']).optional()
  })
)
export type BotSlackSetUp = z.infer<typeof BotSlackSetUp>
export const BOT_SLACK_SET_UP_APP_FOR_ACCOUNT_METHOD = 'bots.slack.setUpAppForAccount'
export const BotSlackSetUpForAccount = lazyZodSchema(() =>
  BotSlackSetUp.extend({ expectedAccountId: Id })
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
/** What the calling bot's git and gh work with. Its run's token names the bot; without one the caller
 *  is a worker's chat. `repository`: null for a command that names none. */
export const BotGitHubSignInParams = lazyZodSchema(() =>
  z.object({
    botToken: z.string().min(1).optional(),
    repository: z.string().regex(GITHUB_REPOSITORY_PATTERN).nullable()
  })
)
/** Connecting an account of its own to a bot, and the one connecting by its id. */
/** `login`: the account the person was asked about, so that one connected since stays. */
export const BotGitHubDisconnectAccount = lazyZodSchema(() =>
  z.object({ botId: Id, login: z.string().min(1) })
)
export const BotGitHubAccountBot = lazyZodSchema(() => z.object({ botId: Id }))
export const BotGitHubConnecting = lazyZodSchema(() => z.object({ connectId: z.uuid() }))
export const BotGitHubUnlink = lazyZodSchema(() => z.object({ userId: GitHubUserId }))

const DiscordSnowflake = lazyZodSchema(() => z.string().regex(DISCORD_SNOWFLAKE_PATTERN))
/** A teammate takes the shared bot off one place, or (`on`) puts it back in a GitHub org. */
export const BotConnectionSet = lazyZodSchema(() =>
  z
    .object({
      botId: Id,
      source: z.enum(['linear', 'github', 'discord']),
      id: Id,
      on: z.boolean()
    })
    .refine(({ source, on }) => !on || source === 'github', 'Only a GitHub org can be put back.')
)
export type BotConnectionChange = Omit<z.infer<typeof BotConnectionSet>, 'botId'>
/** `query`: channels its cloud apps find by these words; `saved`: the ref of the place chosen before. */
export const BotResultPlacesAsk = lazyZodSchema(() =>
  z.object({
    botId: Id,
    query: z.string().trim().min(1).max(80).optional(),
    saved: z.string().trim().max(512).optional()
  })
)
export const BotTeamsBot = lazyZodSchema(() => z.object({ botId: Id }))
export const BotTeamsCompany = lazyZodSchema(() => z.object({ botId: Id, companyId: TeamsId }))
export const BotTeamsPeople = lazyZodSchema(() => BotTeamsCompany.extend({ query: Query }))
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
    appId: z.string().trim().min(1).max(256),
    appSecret: z.string().trim().min(1).max(256),
    /** `host[:port]` of a company's own server; absent for the public one. */
    serverAddress: z
      .string()
      .min(1)
      .max(200)
      .refine((address) => botMcpAppHost(address) === address)
      .optional(),
    /** Update an existing app's secret in place; must match appId and its saved region. */
    replaceAppId: z.string().trim().min(1).max(256).optional()
  })
)
export const BotLarkAppId = lazyZodSchema(() => z.object({ appId: Id }))
export const BotLarkPeople = lazyZodSchema(() => z.object({ appId: Id, query: Query }))
export const BotLarkDisconnect = lazyZodSchema(() => z.object({ botId: Id, appId: Id }))

const TripSource = lazyZodSchema(() => z.enum(CONNECTOR_TRIP_SOURCES))
const ClientLoopback = lazyZodSchema(() =>
  z.object({
    port: z.number().int().min(1024).max(65_535),
    nonce: z.string().regex(CONNECTOR_CONNECT_CODE_PATTERN)
  })
)

/** Where the trip ends, for a page the asking device opens in its own browser. */
const ConnectReturn = lazyZodSchema(() =>
  z.object({
    /** The asking device opens the page in its own browser and brings the result back here. */
    returnTo: z.literal('client').optional(),
    /** Paired desktop's own loopback listener for `returnTo: 'client'`; older hosts ignore it. */
    clientLoopback: ClientLoopback.optional()
  })
)

/** Whom a Slack sign-in may link: whom the link of "Link Orca account" was made for (`pressed`), or
 *  anybody of one workspace. */
const SlackPerson = lazyZodSchema(() =>
  z.union([
    z.object({ pressed: z.string().min(1).max(1_024) }).strict(),
    z.object({ teamId: Id }).strict()
  ])
)
export type SlackPerson = z.infer<typeof SlackPerson>
export type SlackPersonLink = { slackPerson: SlackPerson; expectedAccountId?: string }

/** `switchAccount` is "Not you?", which lets the person pick another account. `addAccess` (GitHub):
 *  the trip adds access, for `workspace` if named; a host that has it answers `addAccess: true`. */
export const ConnectorConnectStart = lazyZodSchema(() =>
  ConnectReturn.extend({
    // Teams starts only with a bot, at `bots.teams.setUp`.
    source: z.enum(CONNECTOR_CONNECT_SOURCES),
    switchAccount: z.boolean(),
    addAccess: z
      .object({ workspace: z.string().regex(GITHUB_LOGIN_PATTERN).optional() })
      .optional(),
    slackPerson: SlackPerson.optional(),
    /** With `slackPerson`: the Orca account the person was shown, which alone may be linked. */
    expectedAccountId: Id.optional()
  })
)
export const BotTeamsSetUp = lazyZodSchema(() =>
  ConnectReturn.extend({ botId: Id, switchAccount: z.boolean().optional() })
)
export const BotTeamsRedeem = lazyZodSchema(() =>
  BotTeamsBot.extend({ result: z.string().regex(CONNECTOR_CONNECT_CODE_PATTERN) })
)
export const BotTeamsWait = lazyZodSchema(() => BotTeamsBot.extend({ tripId: z.uuid() }))
/** `pressed`: what the link of "Link Orca account" in Teams carries; the cloud checks it. */
export const BotTeamsLinkMe = lazyZodSchema(() =>
  ConnectReturn.extend({ pressed: z.string().min(1).max(1_024) })
)
export const ConnectorConnectWait = lazyZodSchema(() => z.object({ tripId: z.uuid() }))
export const ConnectorConnectCancel = lazyZodSchema(() =>
  z.object({
    source: TripSource,
    /** Ends that trip alone, not one another window began since. */
    tripId: z.uuid().optional()
  })
)
/** The "Open Orca" fallback's result, from orca://<source>/link; the host checks its shape. */
export const ConnectorConnectRedeemParams = lazyZodSchema(() =>
  z.object({
    source: TripSource,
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
const TELEGRAM_INITIAL_PHOTO_MAX_BASE64_CHARS = Math.ceil(TELEGRAM_INITIAL_PHOTO_MAX_BYTES / 3) * 4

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
/** `apps`: the caller tells another bot from a person; without it, none is listed. */
export const BotTelegramPeople = lazyZodSchema(() =>
  z.object({ telegramBotId: TelegramNumericId, query: Query, apps: z.literal(true).optional() })
)
export const BotTelegramDisconnect = lazyZodSchema(() =>
  z.object({ botId: Id, telegramBotId: TelegramNumericId })
)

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
