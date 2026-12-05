// `bots.slack.*`, `bots.linear.*`, `bots.github.*`, `bots.discord.*`, `bots.links.*` and `bots.connect.*`: a
// host's Slack, Linear, GitHub and Discord setup, run as that host's own Orca account for whichever client asks.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  SLACK_CONFIG_REFRESH_TOKEN_MAX_LENGTH,
  SLACK_CONFIG_REFRESH_TOKEN_PREFIX
} from '../connector-bot-slack-contract'
import { GITHUB_ID_PATTERN, GITHUB_LOGIN_PATTERN } from '../connector-bot-github-contract'
import { discordBotToken } from '../connector-bot-discord-contract'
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

export const BotDiscordBot = lazyZodSchema(() => z.object({ botId: Id }))
/** The bot's Discord bot token, as pasted; the host sends only a well-formed one, once. */
export const BotDiscordSetUp = lazyZodSchema(() =>
  z.object({
    botId: Id,
    token: z
      .string()
      .max(512)
      .refine((text) => discordBotToken(text) !== null, 'Not a Discord bot token')
  })
)
export const BotDiscordGuild = lazyZodSchema(() => z.object({ botId: Id, guildId: Id }))
export const BotDiscordMembers = lazyZodSchema(() =>
  z.object({ botId: Id, guildId: Id, query: Query })
)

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
