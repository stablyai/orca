// `orca bot connectors`: per service, the tool a bot uses, who it acts as, whether it is signed in on
// this computer, and whether Orca Cloud wakes it there; with the workspaces it is in, as refs.
import { LINEAR_OWN_NAME_COMMANDS, type BotOwnNames } from '../access/bot-own-names'
import { botLinearWorkspaces, botSlackApps, type Bot } from '../../bot-types'
import { isLocalChatTrigger } from '../../automation-event-triggers'
import {
  CONNECTOR_SOURCE_NAMES,
  type ConnectorSource
} from '../../connectors/external-conversation-link'
import {
  chatAppConnectorServices,
  formatCapabilityDetail,
  summarizeCapabilities
} from './bot-connectors-chat'
import type { GoogleAccountView, GoogleServiceReadiness } from '../../google/google-connect-types'
import { GOOGLE_SERVICE_INFO } from '../../google/google-scopes'
import type { LocalChatAppSource } from '../../connectors/chat-app-registry'
import {
  botGoogleConnectState,
  type GoogleHostConnect
} from '../../google/google-bot-connect-state'
import {
  botGoogleAccess,
  botGoogleDefault,
  googleEmailKey,
  type GoogleDefaultRead
} from '../../google/google-bot-accounts'

// Azure Boards is read through the owner's own sign-in; Orca Cloud has no Azure DevOps events to wake a bot on.
export type BotConnectorSource = ConnectorSource | 'google' | 'azure-boards'

export const BOT_CONNECTOR_SOURCE_NAMES: Record<BotConnectorSource, string> = {
  ...CONNECTOR_SOURCE_NAMES,
  google: 'Google',
  'azure-boards': 'Azure Boards'
}

export type BotConnectorService = {
  source: BotConnectorSource
  /** A plugin's chat app only: its own name. */
  name?: string
  tool: string
  /** Who what the tool does shows as: the bot's owner, or the bot itself. */
  actsAs: 'owner' | 'bot'
  /** The name it shows as there, where that isn't the bot's own or just the owner. */
  shownAs?: string
  /** Nobody is named: it couldn't be read, or differs between workspaces. */
  accountUnknown?: true
  signedIn: boolean
  connectionUnknown?: true
  /** The one line to tell the owner when it isn't signed in. */
  gap?: string
  /** Connected to Orca Cloud or local host, which wakes the bot there. */
  wakes: boolean
  /** A link the owner opens to approve what the bot's app newly needs. */
  approveUrl?: string
  /** Which accounts, actions, or limits apply, when that is more than signed in or not. */
  detail?: string
  /** Usable CLI verbs advertised from live capabilities for this bot. */
  verbs?: string[]
  /** Plain-language restrictions or missing grants for this bot. */
  restrictions?: string[]
}

type RefView = { ref: string; label: string }
export type BotConnectorWorkspace = RefView & { source: string; places?: RefView[] }

export type BotConnectorsView = {
  bot: string
  services: BotConnectorService[]
  workspaces: BotConnectorWorkspace[]
  /** Why the workspaces couldn't be listed, when they couldn't. */
  workspacesNote?: string
}

/** The GitHub line while gh is signed out: on a headless Orca server, by its name (orcaSignInServer). */
export function ghSignedOutGap(server: string | null): string {
  return server
    ? `gh is signed out on ${server}. Ask your owner to run \`gh auth login\` on ${server}.`
    : 'gh is signed out on this computer. Ask your owner to run `gh auth login` here.'
}
const GH_MISSING_OWN_NAME =
  "gh isn't installed on this computer. Pushing with git works without it; pull requests and issues need it."
export const GH_MISSING = 'Install the GitHub CLI (gh) on this computer, then run `gh auth login`.'
export const AZURE_BOARDS_SIGNED_OUT =
  'Run `az login` on this computer, or set an Azure DevOps token for Orca.'

export const GH_UNREAD =
  "Orca couldn't read gh's sign-in on this computer; `gh auth status` shows it."
const gitHubStopped = (account?: string): string =>
  `${account ? `The sign-in of ${account}` : 'Its sign-in'} stopped working. Your owner has to connect it again on your GitHub page, under Connectors.`
const LINEAR_STOPPED =
  'Its sign-in stopped working. Your owner has to sign in to Linear again in Settings › Integrations.'
export const LINEAR_NO_KEY =
  'Connect Linear to your bot, or add a Linear API key in Settings › Integrations.'

// linear: a Linear API key or a Connect Linear login on this computer.
// google: the Google accounts connected on this computer; absent from hosts that report none.
// googleApp: whether this computer has a Google app (client) to sign in with.
// googleDefault: this computer's default as the host reads it: an account, none, or unreadable.
// gh: absent when gh's sign-in couldn't be read (a timeout, a locked keyring), so it isn't called signed out.
// server: this host's name when it is a headless Orca server; null on a computer with Orca's window.
export type LocalChatConnectorState = {
  source: LocalChatAppSource
  /** A plugin's chat app only: its own name. */
  name?: string
  tool: string
  actsAs: 'owner' | 'bot'
  available: boolean
  unavailableReason?: string
  verbs?: string[]
  restrictions?: string[]
  detail?: string
}

export type LocalSignIns = {
  gh?: 'signed-in' | 'signed-out' | 'missing'
  server?: string | null
  ownNames?: BotOwnNames
  /** The owner's GitHub logins, for a bot that isn't signed in as them there. */
  ownerGitHubLogins?: readonly string[]
  cloudFailure?: string
  linear: boolean
  google?: readonly GoogleAccountView[]
  googleApp?: boolean
  googleDefault?: GoogleDefaultRead
  /** Absent from hosts older than `orca azure-boards`. */
  azureBoards?: boolean
  localChat?: readonly LocalChatConnectorState[]
}

const OFFER_GOOGLE = '`orca bot connectors --offer google`'
const GOOGLE_HOST_GAPS: Record<Exclude<GoogleHostConnect, 'connected'>, string> = {
  'no-app': `Google isn't set up on this computer; ${OFFER_GOOGLE} asks your owner to set it up.`,
  'signed-out': `Nobody is signed in to Google on this computer; ${OFFER_GOOGLE} asks your owner to sign in.`,
  reconnect: `Google access ended; ${OFFER_GOOGLE} asks your owner to reconnect.`
}

const GOOGLE_STATES: Record<GoogleServiceReadiness['state'], string> = {
  ready: 'ready',
  'needs-permission': 'not allowed',
  'api-disabled': 'API off',
  'blocked-by-admin': 'blocked by admin',
  error: 'not working'
}

/** Google's row: the owner's accounts on this computer, if the owner turned Google on for this bot. */
function googleService(
  bot: Pick<Bot, 'google' | 'googleAccounts'>,
  hostAccounts: readonly GoogleAccountView[],
  app: boolean,
  computerDefault: GoogleDefaultRead
): BotConnectorService {
  // Only the accounts the bot may use, and the default its calls without --account go to: the
  // host's rule, so an unreadable default marks none.
  const { allowed, host, accounts } = botGoogleConnectState(bot, {
    client: app,
    accounts: hostAccounts
  })
  const read = botGoogleDefault(botGoogleAccess(bot), computerDefault)
  const defaultAccount = 'email' in read ? read.email : null
  const isDefault = (account: GoogleAccountView): boolean =>
    defaultAccount !== null && googleEmailKey(account.email) === defaultAccount
  const connected = accounts.filter((account) => account.status === 'connected')
  const gap = !allowed
    ? `Run ${OFFER_GOOGLE} to ask your owner.`
    : host === 'connected'
      ? undefined
      : accounts.length === 0 && hostAccounts.length > 0
        ? `None of the Google accounts on this computer is chosen for you; ${OFFER_GOOGLE} asks your owner.`
        : GOOGLE_HOST_GAPS[host]
  // A signed-out default stays listed: calls without --account still go to it, and fail.
  const signedOutDefault = accounts.find(
    (account) => isDefault(account) && account.status !== 'connected'
  )
  const detail = [
    ...(signedOutDefault
      ? [`${signedOutDefault.email} (default): signed out, needs reconnecting`]
      : []),
    ...connected.map(
      (account) =>
        `${account.email}${isDefault(account) ? ' (default)' : ''}: ${account.services
          .map(
            (service) =>
              `${GOOGLE_SERVICE_INFO[service.service].label} ${GOOGLE_STATES[service.state]}`
          )
          .join(', ')}`
    )
  ].join('; ')
  return {
    source: 'google',
    tool: 'orca gmail|calendar|contacts',
    actsAs: 'owner',
    signedIn: gap === undefined,
    ...(gap ? { gap } : {}),
    wakes: false,
    ...(detail ? { detail } : {})
  }
}

const SLACK_NO_APP = 'Run `orca bot connectors --offer slack` to show your owner a Connect card.'
const SLACK_NOT_INSTALLED =
  "Your Slack app isn't installed. Ask your owner to finish its setup, or remove it, under Slack on your page in Orca."

export type CloudSourceVerb = { status: string; reason?: string }

/** What Orca Cloud says a bot can act through; Slack is listed once its app is installed. */
export type CloudSource = {
  source: string
  approveUrl?: string
  verbs?: Record<string, CloudSourceVerb>
}

function gitHubService(
  bot: Pick<Bot, 'github'>,
  { gh, ownNames, ownerGitHubLogins = [], server }: LocalSignIns
): BotConnectorService {
  const as = ownNames?.github
  const connected = typeof as === 'object' ? as : undefined
  const shownAs = as === 'bot' ? 'orca-bots' : connected?.account
  const isStopped = as === 'stopped' || connected?.stopped === true
  const signedIn =
    as === 'bot'
      ? gh !== 'missing'
      : connected
        ? !isStopped && gh !== 'missing'
        : !isStopped && as !== 'none' && gh === 'signed-in'
  const signedOutGap = gh === 'signed-out' ? ghSignedOutGap(server ?? null) : GH_UNREAD
  const missingGap = shownAs ? GH_MISSING_OWN_NAME : GH_MISSING
  return {
    source: 'github',
    tool: 'gh',
    actsAs: shownAs ? 'bot' : 'owner',
    ...(shownAs ? { shownAs } : {}),
    ...(ownNames && !shownAs && as !== 'owner' ? { accountUnknown: true as const } : {}),
    ...(shownAs && ownerGitHubLogins.length > 0
      ? {
          detail: `Your owner is ${ownerGitHubLogins.map((login) => `@${login}`).join(' or ')} there.`
        }
      : {}),
    signedIn,
    ...(signedIn
      ? {}
      : {
          gap:
            as === 'none'
              ? "This bot can't work on GitHub on this computer yet."
              : isStopped
                ? gitHubStopped(connected?.account)
                : gh === 'missing'
                  ? missingGap
                  : signedOutGap
        }),
    wakes: bot.github !== null
  }
}

function linearService(
  bot: Pick<Bot, 'linear' | 'linearWorkspaces'>,
  { linear, ownNames }: LocalSignIns
): BotConnectorService {
  const as = ownNames?.linear
  const own = as === 'bot'
  const signedIn = own || (as !== 'stopped' && linear)
  return {
    source: 'linear',
    tool: 'orca linear',
    actsAs: own ? 'bot' : 'owner',
    ...(ownNames && !own && as !== 'owner' ? { accountUnknown: true as const } : {}),
    signedIn,
    ...(own ? { detail: `Under this name only \`${LINEAR_OWN_NAME_COMMANDS}\`.` } : {}),
    ...(signedIn ? {} : { gap: as === 'stopped' ? LINEAR_STOPPED : LINEAR_NO_KEY }),
    wakes: botLinearWorkspaces(bot).length > 0
  }
}

/**
 * Each service's row, from the bot's links and what this computer is signed in to. `cloud`: Orca
 * Cloud's sources, when it answered; a local app record alone does not confirm an install.
 */
export function botConnectorServices(
  bot: Pick<
    Bot,
    'slack' | 'slackApps' | 'linear' | 'linearWorkspaces' | 'github' | 'google' | 'googleAccounts'
  > &
    Partial<Pick<Bot, 'discordServers' | 'teamsCompanies'>>,
  local: LocalSignIns,
  cloud?: readonly CloudSource[]
): BotConnectorService[] {
  const hasApp = botSlackApps(bot).length > 0
  const cloudSlack = cloud?.find((entry) => entry.source === 'slack')
  // A created app whose install Slack refused or nobody finished is not connected.
  const slack = cloudSlack !== undefined
  const slackUnknown = hasApp && cloud === undefined
  const slackCaps = slack ? summarizeCapabilities(cloudSlack.verbs) : {}
  const slackDetail = formatCapabilityDetail(slackCaps.verbs, slackCaps.restrictions)
  return [
    gitHubService(bot, local),
    linearService(bot, local),
    {
      source: 'slack',
      tool: 'orca slack',
      actsAs: 'bot',
      signedIn: slack,
      ...(slackUnknown ? { connectionUnknown: true as const } : {}),
      ...(slack
        ? {}
        : {
            gap: slackUnknown
              ? (local.cloudFailure ?? 'Try again.')
              : hasApp
                ? SLACK_NOT_INSTALLED
                : SLACK_NO_APP
          }),
      wakes: slack,
      ...(slackCaps.verbs ? { verbs: slackCaps.verbs } : {}),
      ...(slackCaps.restrictions ? { restrictions: slackCaps.restrictions } : {}),
      ...(slackDetail ? { detail: slackDetail } : {}),
      ...(cloudSlack?.approveUrl ? { approveUrl: cloudSlack.approveUrl } : {})
    },
    ...chatAppConnectorServices(bot, local, cloud),
    ...(local.google
      ? [
          googleService(
            bot,
            local.google,
            local.googleApp === true,
            local.googleDefault ?? { email: null }
          )
        ]
      : []),
    ...(local.azureBoards === undefined
      ? []
      : [
          {
            source: 'azure-boards' as const,
            tool: 'orca azure-boards',
            actsAs: 'owner' as const,
            signedIn: local.azureBoards,
            ...(local.azureBoards ? {} : { gap: AZURE_BOARDS_SIGNED_OUT }),
            wakes: false
          }
        ])
  ]
}

function serviceLines(service: BotConnectorService, botName: string): string[] {
  const name = service.name ?? BOT_CONNECTOR_SOURCE_NAMES[service.source]
  const shownAs = service.shownAs ?? (service.actsAs === 'owner' ? 'your owner' : botName)
  const as = service.accountUnknown ? '' : `, as ${shownAs}`
  const state = service.connectionUnknown
    ? `Couldn’t check connection. ${service.gap ?? ''}`.trim()
    : service.signedIn
      ? service.actsAs === 'bot'
        ? 'Connected.'
        : 'Signed in.'
      : // GitHub's signed-out line says so itself.
        service.source === 'github' && service.gap !== GH_MISSING
        ? (service.gap ?? '')
        : `${service.actsAs === 'bot' ? 'Not connected.' : 'Not signed in.'} ${service.gap ?? ''}`.trim()
  const wakes =
    service.source !== 'github' && service.source !== 'linear'
      ? null
      : service.wakes
        ? `  Connected: Orca wakes ${botName} on @mentions and watched events here.`
        : `  Not connected for wakes: \`orca bot connectors --offer ${service.source}\` to be @mentioned or to watch.`
  return [
    `${name}: \`${service.tool}\`${as}. ${state}`,
    ...(service.detail ? [`  ${service.detail}`] : []),
    ...(wakes ? [wakes] : []),
    ...(service.approveUrl ? [`  Ask your owner to approve: ${service.approveUrl}`] : [])
  ]
}

const AUTOMATION_WORKSPACE_SOURCES: ReadonlySet<string> = new Set(['slack', 'github', 'linear'])

function isAutomationWorkspace(workspace: BotConnectorWorkspace): boolean {
  return AUTOMATION_WORKSPACE_SOURCES.has(workspace.source) || isLocalChatTrigger(workspace)
}

function formatWorkspaceLines(workspaces: readonly BotConnectorWorkspace[]): string[] {
  return workspaces.flatMap((workspace) => [
    `${workspace.ref}  ${workspace.source}: ${workspace.label}`,
    ...(workspace.places ?? []).map((place) => `  ${place.ref}  ${place.label}`)
  ])
}

export function formatBotConnectors(view: BotConnectorsView): string {
  const automationPlaces = formatWorkspaceLines(view.workspaces.filter(isAutomationWorkspace))
  const otherPlaces = formatWorkspaceLines(
    view.workspaces.filter((workspace) => !isAutomationWorkspace(workspace))
  )
  const placeLines =
    automationPlaces.length > 0
      ? [...automationPlaces, ...(view.workspacesNote ? [view.workspacesNote] : [])]
      : [view.workspacesNote ?? 'Nowhere yet.']
  return [
    ...view.services.flatMap((service) => serviceLines(service, view.bot)),
    '',
    `Where ${view.bot} is (refs for automations):`,
    ...placeLines,
    ...(otherPlaces.length > 0
      ? ['', 'Other chat places (not for automations):', ...otherPlaces]
      : [])
  ].join('\n')
}
