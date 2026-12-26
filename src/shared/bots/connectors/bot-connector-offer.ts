// The Connect card a bot asks Orca to put in its chat (`orca bot connectors --offer`). Older clients and
// the phone paint its `text` as a plain line.
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type {
  AgentJournalItemBody,
  AgentJournalPlainStatusItem
} from '../../agent-session/journal/agent-session-journal-types'
import { CONNECTOR_SOURCE_NAMES } from '../../connectors/external-conversation-link'
import { botLinearWorkspaces, botSlackApps, type Bot } from '../../bot-types'
import { googleBotAsk, type GoogleBotConnectState } from '../../google/google-bot-connect-state'
import { CONNECTOR_OFFER_NO_DIRECTIONS } from './connector-offer-directions'
import {
  BOT_MAX_GITHUB_REPOS,
  GITHUB_REPO_FULL_NAME_PATTERN,
  botGitHubRepos,
  botGitHubReposInclude
} from './bot-github-repos'
import {
  orcaCloudNeedsSignIn,
  serverSignInSteps,
  thisHost,
  type OrcaSignInServer
} from '../hosts/host-orca-sign-in'

export const CONNECTOR_OFFER_SOURCES = ['slack', 'linear', 'github', 'google'] as const
export type ConnectorOfferSource = (typeof CONNECTOR_OFFER_SOURCES)[number]
/** The sources whose card a bot's own links decide; Google's depends on this computer too. */
export type LinkedOfferSource = Exclude<ConnectorOfferSource, 'google'>

export const CONNECTOR_OFFER_NAMES: Record<ConnectorOfferSource, string> = {
  ...CONNECTOR_SOURCE_NAMES,
  google: 'Google'
}

/** What `--offer` takes: the connectors, and webhooks, which are offered only as Sign in. */
export const OFFER_SOURCES = [...CONNECTOR_OFFER_SOURCES, 'webhook'] as const
export type OfferSource = (typeof OFFER_SOURCES)[number]

export const CONNECTOR_OFFER_PRESENTATION = 'connector-offer'

export const ConnectorOfferSchema = lazyZodSchema(() =>
  z.object({
    botId: z.string().min(1),
    source: z.enum(OFFER_SOURCES),
    /** A GitHub organization the owner named that the bot isn't in yet: the card adds it. */
    workspace: z.string().trim().min(1).max(200).optional(),
    /** Already connected: the card adds access (GitHub repositories or organizations, or another
     *  Slack or Linear workspace). */
    addAccess: z.literal(true).optional(),
    /** The host is signed out of Orca: the card is a Sign in line for the source's events. */
    signIn: z.literal(true).optional(),
    /** GitHub: the repositories (owner/name) the bot asks to be limited to. An older client drops it
     *  and shows its card without them, which changes nothing. */
    repos: z
      .array(z.string().regex(GITHUB_REPO_FULL_NAME_PATTERN))
      .max(BOT_MAX_GITHUB_REPOS)
      .optional()
  })
)

export type ConnectorOffer = z.infer<typeof ConnectorOfferSchema>

/** Only GitHub cards scope by org (`--workspace`); Slack and Linear cards are always unscoped. */
export function connectorOfferWorkspace(
  source: OfferSource,
  workspace: string | undefined
): string | undefined {
  return source === 'github' ? workspace : undefined
}

/** What a connected source's add-access card adds: GitHub's install page covers both repositories and orgs. */
export function addAccessWhat(source: LinkedOfferSource): string {
  return source === 'github'
    ? 'more GitHub repositories or organizations'
    : `another ${CONNECTOR_OFFER_NAMES[source]} workspace`
}

// "Slack events", "Webhooks": what a sign-in card is for.
function signInWhat(source: OfferSource): string {
  return source === 'webhook' ? 'Webhooks' : `${CONNECTOR_OFFER_NAMES[source]} events`
}

/** The line a client that can't draw the card shows instead; `server` names a headless host. */
export function connectorOfferText(
  offer: ConnectorOffer,
  botName: string,
  server?: OrcaSignInServer
): string {
  if (offer.signIn || offer.source === 'webhook') {
    const steps = serverSignInSteps(server, botName, 'owner')
    return steps
      ? `${signInWhat(offer.source)} need Orca Cloud sign-in on ${server}. ${steps} Then tell ${botName}.`
      : `${signInWhat(offer.source)} need Orca Cloud sign-in. Sign in to Orca Cloud on your computer, then tell ${botName}.`
  }
  const name = CONNECTOR_OFFER_NAMES[offer.source]
  if (offer.repos?.length) {
    return `${botName} asks to listen to these GitHub repositories: ${offer.repos.join(', ')}. Choose them under Repositories on GitHub on ${botName}'s page in Orca on your computer.`
  }
  if (offer.addAccess && offer.source !== 'google') {
    return `${botName} asks to add ${addAccessWhat(offer.source)}. Add them from ${name} on ${botName}'s page in Orca on your computer.`
  }
  const workspace = connectorOfferWorkspace(offer.source, offer.workspace)
  const what = workspace ? `${name} (${workspace})` : name
  return `${botName} asks to connect ${what}. Connect it from Add connector on ${botName}'s page in Orca on your computer.`
}

export function connectorOfferBody(
  offer: ConnectorOffer,
  botName: string,
  server?: OrcaSignInServer
): AgentJournalPlainStatusItem & { connectorOffer: ConnectorOffer } {
  return {
    kind: 'status',
    text: connectorOfferText(offer, botName, server),
    presentation: CONNECTOR_OFFER_PRESENTATION,
    connectorOffer: offer
  }
}

/** The offer on a journal item, or null when it carries none or one this build can't read. */
export function connectorOfferOf(body: AgentJournalItemBody): ConnectorOffer | null {
  if (!('connectorOffer' in body)) {
    return null
  }
  const parsed = ConnectorOfferSchema.safeParse(body.connectorOffer)
  return parsed.success ? parsed.data : null
}

type OfferingBot = Pick<Bot, 'slack' | 'slackApps' | 'linear' | 'linearWorkspaces' | 'github'>

function connected(bot: OfferingBot, source: LinkedOfferSource): boolean {
  return source === 'slack'
    ? botSlackApps(bot).length > 0
    : source === 'linear'
      ? botLinearWorkspaces(bot).length > 0
      : bot.github !== null
}

/** Whether a linked connect card (`slack`/`linear`/`github`) is connected; Slack and Linear are unscoped. */
export function isLinkedConnectorOfferConnected(
  bot: OfferingBot,
  offer: Pick<ConnectorOffer, 'source' | 'workspace'> & { source: LinkedOfferSource },
  connectedNames?: readonly string[]
): boolean {
  if (!connected(bot, offer.source)) {
    return false
  }
  const wanted = connectorOfferWorkspace(offer.source, offer.workspace)?.toLowerCase()
  if (!wanted) {
    return true
  }
  return connectedNames?.some((name) => name.toLowerCase() === wanted) ?? false
}

/**
 * A host signed out of Orca offers Sign in for what reaches the bot through Orca Cloud: webhooks, or a
 * connector it already has (one it lacks gets the Connect card, whose setup asks for sign-in first).
 * Null when the offer isn't a sign-in one.
 */
export function signInOfferReply(
  bot: OfferingBot,
  source: OfferSource,
  /** The host's link to Orca Cloud (ConnectorCloudStatus); undefined without Orca Cloud. */
  status: string | undefined,
  server?: OrcaSignInServer
): { offered: boolean; message: string } | null {
  const signedOut = orcaCloudNeedsSignIn(status)
  if (source === 'google' || (source !== 'webhook' && !(signedOut && connected(bot, source)))) {
    return null
  }
  // Only a known link says signed in: no Orca Cloud at all is no proof of it.
  if (status === undefined) {
    return {
      offered: false,
      message: `${thisHost(server)} has no Orca Cloud connection, so it can't make webhooks; no card was shown.`
    }
  }
  if (!signedOut) {
    // Signed in; only a link that says ok is worth setting the webhook up again on.
    const why =
      status === 'ok'
        ? 'Set up the webhook again.'
        : status === 'unreachable'
          ? "It can't reach Orca Cloud right now; set up the webhook again once it can."
          : 'Orca Cloud refuses its link right now; tell your owner instead of trying again.'
    return {
      offered: false,
      message: `${thisHost(server)} is signed in to Orca Cloud, so webhooks need no card; no card was shown. ${why}`
    }
  }
  return {
    offered: true,
    message: `Your owner now sees a Sign in line for ${signInWhat(source).toLowerCase()} in this chat. Once they sign in, they'll tell you; then save it again.${CONNECTOR_OFFER_NO_DIRECTIONS}`
  }
}

/** What `bot connectors --offer` answers. A source the bot has gets the card that adds access (more GitHub
 *  repositories or organizations, or another workspace). The bot eval's stand-in answers with it too. */
export function connectorOfferReply(
  bot: OfferingBot,
  source: LinkedOfferSource,
  workspace: string | undefined
): { offered: boolean; message: string; addAccess?: true } {
  const name = CONNECTOR_OFFER_NAMES[source]
  const scoped = connectorOfferWorkspace(source, workspace)
  if (connected(bot, source)) {
    return {
      offered: true,
      addAccess: true,
      message: `${name} is already connected. Your owner now sees a card in this chat to add ${addAccessWhat(source)}${scoped ? ` (${scoped})` : ''}; don't ask which. Before using a new one, check with \`orca bot connectors\`.`
    }
  }
  return {
    offered: true,
    message: `Your owner now sees a Connect card for ${name}${scoped ? ` (${scoped})` : ''} in this chat; it turns to Connected once they connect it.${CONNECTOR_OFFER_NO_DIRECTIONS} Before using it, check with \`orca bot connectors\`.`
  }
}

/** What `bot connectors --offer github --repos` answers. A bot already limited gets a card that adds them to
 *  its repositories, never one that replaces them; a bot that hears every repository gets one that limits it. */
export function gitHubReposOfferReply(
  bot: Pick<Bot, 'github'>,
  repos: readonly string[]
): { offered: boolean; message: string } {
  const list = repos.join(', ')
  const chosen = bot.github ? botGitHubRepos(bot) : null
  // A bot that hears every repository asks to be limited to these; only a limited one can have them all.
  if (chosen !== null && botGitHubReposInclude(bot, repos)) {
    return {
      offered: false,
      message: `GitHub already reaches you in these repositories: ${list}; no card was shown.`
    }
  }
  const card = !bot.github
    ? `a Connect card for GitHub in this chat; once it is connected, the card lets them limit you to these repositories: ${list}`
    : chosen === null
      ? `a card in this chat to limit your GitHub to these repositories: ${list}. Once they choose it, mentions, events and automations in any other repository stop reaching you`
      : `a card in this chat to add these repositories to the ones you listen to: ${list}. The ones you have stay`
  return {
    offered: true,
    message: `Your owner now sees ${card}. Until they choose, nothing changes.${CONNECTOR_OFFER_NO_DIRECTIONS} Check with \`orca bot connectors\`.`
  }
}

/** What `bot connectors --offer google` answers; a card only where the owner can answer it. */
export function googleOfferReply(
  state: GoogleBotConnectState,
  context: { headless: boolean; botName: string }
): { offered: boolean; message: string } {
  const ask = googleBotAsk(state, { ...context, from: 'offer' })
  return { offered: ask.kind === 'card', message: ask.message }
}
