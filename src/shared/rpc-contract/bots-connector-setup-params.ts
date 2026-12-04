// `bots.slack.*`, `bots.linear.*`, `bots.github.*` and `bots.connect.*`: a host's Slack, Linear and
// GitHub setup, run as that host's own Orca account for whichever client asks.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  SLACK_CONFIG_REFRESH_TOKEN_MAX_LENGTH,
  SLACK_CONFIG_REFRESH_TOKEN_PREFIX
} from '../connector-bot-slack-contract'
import { GITHUB_ID_PATTERN, GITHUB_LOGIN_PATTERN } from '../connector-bot-github-contract'
import { CONNECTOR_CONNECT_SOURCES } from '../connectors/connector-cloud-contract'
import {
  GITHUB_LOGIN_MAX,
  GITHUB_PEOPLE_MAX_OWNERS,
  GITHUB_PEOPLE_MAX_REPOSITORIES,
  GITHUB_REPOSITORY_NAME_MAX
} from '../bots/github-people-scope'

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
/** The connected repositories and whole-account installs whose people the Add picker lists,
 *  already bounded by gitHubPeopleScope; `more` says the installations held more than was sent. */
export const BotGitHubPeople = lazyZodSchema(() =>
  z.object({
    /** The first linked GitHub login, recorded with the read it starts. */
    owner: z.string().max(GITHUB_LOGIN_MAX).nullable(),
    scope: z.object({
      repositories: z
        .array(z.string().max(GITHUB_REPOSITORY_NAME_MAX))
        .max(GITHUB_PEOPLE_MAX_REPOSITORIES),
      owners: z.array(z.string().max(GITHUB_LOGIN_MAX)).max(GITHUB_PEOPLE_MAX_OWNERS),
      more: z.boolean()
    })
  })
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
