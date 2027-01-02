// The desktop's reads of the GitHub routes; the cloud's side lands with them.
// Every route acts as the caller's Orca account: confirm and set-default touch only that account's
// own link and default, and a link token is single use.
import * as z from 'zod'
import type { GitHubWorksAs } from './connectors/connector-works-as'
import { lazyZodSchema } from './schema/lazy-zod-schema'

/** How people ask a bot on GitHub: "@orca-bots ranger …" in an issue or pull request comment. */
export const GITHUB_BOT_MENTION = '@orca-bots'

// Exactly the cloud's (connector-contract), so both sides accept the same ids and logins.
/** GitHub's numeric ids (users, installations), as strings. */
export const GITHUB_ID_PATTERN = /^[1-9][0-9]{0,19}$/
const GitHubId = lazyZodSchema(() => z.string().regex(GITHUB_ID_PATTERN))
/** A GitHub user or organization name, Enterprise Managed Users' `_shortcode` included. */
export const GITHUB_LOGIN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/
const GitHubLogin = lazyZodSchema(() => z.string().regex(GITHUB_LOGIN_PATTERN))

const GitHubUser = lazyZodSchema(() =>
  z.object({
    /** The only thing the cloud matches a comment's author on. */
    userId: GitHubId,
    login: GitHubLogin
  })
)

/** The Orca app's own user, `<app>[bot]`. */
const GitHubAppUser = lazyZodSchema(() =>
  z.object({ userId: GitHubId, login: z.string().regex(/^[a-z0-9-]+\[bot\]$/) })
)

/** One GitHub user the Orca account is linked as; each counts as the owner. */
const GitHubLinkedAccount = lazyZodSchema(() =>
  GitHubUser.extend({
    /** The ids of the installations this user can see. */
    installations: z.array(GitHubId),
    /** Who takes this user's requests when a comment names none; null when unset. */
    defaultBotId: z.string().nullable()
  })
)
export type ConnectorGitHubLinkedAccount = z.infer<typeof GitHubLinkedAccount>

const WorksAs: z.ZodType<GitHubWorksAs> = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('account'),
      name: z.string(),
      connected: z.literal(true).optional().catch(undefined)
    }),
    z.object({ kind: z.literal('stopped'), name: z.string() }),
    z.object({
      kind: z.literal('bot'),
      canSignIn: z.boolean(),
      onTeam: z.literal(true).optional().catch(undefined),
      pushesAsPerson: z.literal(true).optional().catch(undefined)
    }),
    z.object({ kind: z.literal('none') })
  ])
)

// GET `${github}/state`: the GitHub users this Orca account is linked as, and the Orca app's
// installations they can see.
export const ConnectorGitHubState = lazyZodSchema(() =>
  z.object({
    /** GitHub's install page for the Orca app, signed for this account. */
    installUrl: z.string().url(),
    /** The first linked user; null until the owner connects GitHub from Orca. */
    account: GitHubUser.nullable(),
    /** Every linked user, oldest first; missing from an older cloud, which links one (`account`).
     *  Read entry by entry: an entry this build can't read is left out, never the whole list, since a
     *  present list is what scopes Unlink to one user. */
    accounts: z
      .unknown()
      .transform((value): ConnectorGitHubLinkedAccount[] =>
        (Array.isArray(value) ? value : []).flatMap((entry) => {
          const parsed = GitHubLinkedAccount.safeParse(entry)
          return parsed.success ? [parsed.data] : []
        })
      )
      .optional(),
    installations: z.array(
      z.object({
        installationId: GitHubId,
        /** The user or organization the app is installed on. */
        accountLogin: GitHubLogin,
        /** Null when the app may use every repository of that account. */
        repositories: z.array(z.object({ fullName: z.string().min(1) })).nullable(),
        /** How far the app may go with code there; absent when its owner hasn't approved it, or an
         *  older cloud doesn't say. */
        codeAccess: z.enum(['read', 'write']).optional().catch(undefined),
        /** GitHub's page where the account's owner approves what the app asks for. */
        settingsUrl: z.string().url().optional().catch(undefined)
      })
    ),
    /** For the name on the commits of a bot that works as the app; absent from an older cloud and while
     *  that is off. */
    app: GitHubAppUser.optional().catch(undefined),
    /** True when GitHub refuses Orca because the organization's IP allow list blocks it. */
    ipAllowListBlocked: z.boolean().optional().catch(undefined),
    /** The first linked user's default (see `accounts`). */
    defaultBotId: z.string().nullable(),
    /** gh's sign-in on the host that answered, which its bots act through; set by the host, never
     *  by the cloud. Absent from an older host; a value this build doesn't know reads as absent. */
    gh: z.enum(['signed-in', 'signed-out', 'missing']).optional().catch(undefined),
    /** Whose name each bot works under, set by the host as `gh` is; absent while the account isn't on
     *  for it. */
    worksAs: z
      .array(
        z.object({
          botId: z.string(),
          /** Absent where its host can't tell. */
          as: WorksAs.optional().catch(undefined),
          /** An account can be connected to this bot there. */
          mayConnect: z.literal(true).optional().catch(undefined)
        })
      )
      .optional()
      .catch(undefined)
  })
)
export type ConnectorGitHubState = z.infer<typeof ConnectorGitHubState>
export type ConnectorGitHubInstallation = ConnectorGitHubState['installations'][number]

// GET `${github}/users?q=<username>`: the GitHub user with that username, found by exact match, as
// {id: numeric user id, name: login}; complete as for Slack's.
export const ConnectorGitHubUsersResponse = lazyZodSchema(() =>
  z.object({
    members: z.array(z.object({ id: GitHubId, name: GitHubLogin })),
    complete: z.boolean()
  })
)
export type ConnectorGitHubUsersResponse = z.infer<typeof ConnectorGitHubUsersResponse>

/** The desktop's own code for a cloud with GitHub off (every GitHub route answers 404). */
export const BOT_GITHUB_OFF = 'github_off'

/** Every linked GitHub user, as rows; an older cloud's one `account` (or the first, when no entry
 *  of `accounts` could be read) is the only one. */
export function gitHubLinkedAccounts(state: ConnectorGitHubState): ConnectorGitHubLinkedAccount[] {
  if (state.accounts && state.accounts.length > 0) {
    return state.accounts
  }
  return state.account
    ? [
        {
          ...state.account,
          installations: state.installations.map((entry) => entry.installationId),
          defaultBotId: state.defaultBotId
        }
      ]
    : []
}

/** The linked user an installation's row names: the first linked one that sees it, else the first. A
 *  teammate is sent only the users this names. */
export function gitHubUserFor(
  state: ConnectorGitHubState,
  installationId: string | undefined
): ConnectorGitHubLinkedAccount | null {
  const accounts = gitHubLinkedAccounts(state)
  return (
    accounts.find(
      (entry) => installationId !== undefined && entry.installations.includes(installationId)
    ) ??
    accounts[0] ??
    null
  )
}

/** gh is signed out on the host that answered, so its bots can't act on GitHub as their owner. */
export function ghSignedOut(state: ConnectorGitHubState | null): boolean {
  return state?.gh === 'signed-out'
}

/** Whose name that bot works under there; undefined while its host doesn't say. */
export function gitHubWorksAsOf(
  state: ConnectorGitHubState | null,
  botId: string
): GitHubWorksAs | undefined {
  return state?.worksAs?.find((entry) => entry.botId === botId)?.as
}

/** Whether the bot has an account of its own there, working or not. */
export function hasConnectedGitHubAccount(worksAs: GitHubWorksAs | undefined): boolean {
  return worksAs?.kind === 'stopped' || (worksAs?.kind === 'account' && worksAs.connected === true)
}

/** The account given to the bot, and what the person looking can do with it: a teammate nothing. */
export function gitHubOwnAccount(
  state: ConnectorGitHubState | null,
  botId: string,
  teammate: boolean
): { isConnected: boolean; isStopped: boolean; login: string | null; mayConnect: boolean } {
  const entry = state?.worksAs?.find((one) => one.botId === botId)
  const as = entry?.as
  const isConnected = hasConnectedGitHubAccount(as)
  return {
    isConnected,
    isStopped: as?.kind === 'stopped',
    /** The one to disconnect. */
    login: isConnected && !teammate && as && 'name' in as ? as.name : null,
    mayConnect: !teammate && entry?.mayConnect === true
  }
}

/** The account the bot works as on GitHub, as it is written there; null where it can't work there yet,
 *  undefined where its host doesn't say, or the person's git login is part of it. */
export function gitHubAccountWorkedAs(
  state: ConnectorGitHubState | null,
  botId: string
): string | null | undefined {
  const worksAs = gitHubWorksAsOf(state, botId)
  if (worksAs?.kind === 'none') {
    return null
  }
  if (worksAs?.kind === 'bot' && worksAs.pushesAsPerson) {
    return undefined
  }
  return worksAs && ('name' in worksAs ? `@${worksAs.name}` : 'orca-bots')
}

/** Linked, with an installation: a bot turned on for GitHub answers there. */
export function gitHubOn(state: ConnectorGitHubState): boolean {
  return state.account !== null && state.installations.length > 0
}
