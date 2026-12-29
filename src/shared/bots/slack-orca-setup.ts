// Setting up a bot in Slack where one approval of Orca serves the whole workspace (the cloud's `viaOrca`):
// what the desktop and the phone do next. Without such a workspace, all of it says today's way.
import {
  slackTeamState,
  type BotSlackResult,
  type ConnectorBotSlackAppResponse,
  type ConnectorBotSlackStateResponse,
  type ConnectorBotSlackViaOrcaResponse
} from '../connector-bot-slack-contract'

type SlackOrcaWorkspace = NonNullable<ConnectorBotSlackStateResponse['viaOrca']>[number]

/**
 * What a setup waiting for Orca's approval says:
 * - first: nobody approved Orca yet, and Slack's page is still to open.
 * - already: someone of theirs allowed it, and this person hasn't been sent to Slack.
 * - waiting: Slack's page was opened.
 * - declined: it ended without an approval.
 * - unopened: Slack's page is still to open for any other reason, or nothing here says it was opened.
 */
export type SlackOrcaScreen = 'first' | 'already' | 'waiting' | 'declined' | 'unopened'

/** Slack asks about Orca, once for the workspace. */
export type SlackOrcaStep = {
  kind: 'orca'
  teamId: string
  teamName?: string
  screen: SlackOrcaScreen
  /** Slack's page, until it is opened. */
  link: { authorizeUrl: string; expiresAt: number; attempt: number } | null
  /** Getting a new link. */
  busy?: true
}
/** Orca adds the bot, with nothing to press in Slack. */
export type SlackAddingStep = { kind: 'adding'; teamId: string }
/** Slack's answer to adding the bot got lost: the person looks in Slack, then Orca tries again. */
type LostStep = { kind: 'uncertain'; teamId: string }
/** Orca is allowed there, yet Slack wants this bot approved by itself, as today. */
type OwnApprovalStep = { kind: 'prepare'; teamId: string; update: false; ownApproval: true }
/** Orca is allowed there, and Slack lets it ask the admin for this bot, or did. */
export type SlackAdminStep = {
  kind: 'admin'
  teamId: string
  approval: 'needed' | 'requested' | 'denied'
  /** Check again was pressed, and the admin still hasn't answered. */
  checked?: true
  /** Desktop: the Orca account the setup began with, which it stays on. */
  sharedAccountId?: string
}

/** What was pressed on SlackAdminStep: `ask` has Slack ask the admin, `check` looks for their answer. */
export type SlackAdminPress = 'ask' | 'check'

const ADDING_POLL_MS = 3_000
// Longer than the cloud takes to add a bot, even one whose adding broke off.
const ADDING_POLL_FOR_MS = 5 * 60_000
const NO_ANSWER = 'slack_unavailable'

// Where each bot's newest attempt got to: the cloud says `waiting` before Slack's page was opened too.
const reached = new Map<string, { attempt: number; screen: SlackOrcaScreen }>()
const reachedKey = (botId: string, teamId: string): string => `${botId} ${teamId}`
let attempts = 0

/** An older attempt's late answer changes nothing. */
function setReached(botId: string, teamId: string, attempt: number, screen: SlackOrcaScreen): void {
  const key = reachedKey(botId, teamId)
  if (attempt >= (reached.get(key)?.attempt ?? 0)) {
    reached.set(key, { attempt, screen })
  }
}

/** "Only once" holds while Orca is in none of their workspaces, but for this one's open link. */
const screenNow = (
  screen: SlackOrcaScreen,
  state: ConnectorBotSlackStateResponse,
  teamId: string
): SlackOrcaScreen =>
  screen === 'first' &&
  state.viaOrca?.some((entry) => entry.teamId !== teamId || entry.step !== 'waiting')
    ? 'unopened'
    : screen

const ownApproval = (teamId: string): OwnApprovalStep => ({
  kind: 'prepare',
  teamId,
  update: false,
  ownApproval: true
})

/** The bot's place in that workspace, or with none named the one its setup was left in. */
export function slackOrcaWorkspace(
  state: ConnectorBotSlackStateResponse,
  teamId?: string
): SlackOrcaWorkspace | null {
  const found = state.viaOrca?.find((entry) => {
    const app = slackTeamState(state, entry.teamId).state
    // A bot with its own app goes on with that one, unless Orca is adding it right now.
    const open = app === 'not_created' || (app === 'created' && entry.step === 'adding')
    const left = entry.step === 'waiting' || entry.step === 'adding'
    return open && (teamId === undefined ? left : entry.teamId === teamId)
  })
  return found ?? null
}

/** Workspaces to offer: `known` ones first, then any other where Orca is allowed. */
export function slackSetupTeamIds(
  state: ConnectorBotSlackStateResponse,
  known: readonly string[]
): string[] {
  const orca = (state.viaOrca ?? []).map((entry) => entry.teamId)
  return [...new Set([...known, ...orca.filter((id) => slackOrcaWorkspace(state, id))])]
}

/** Whether a bot is in Slack somewhere. `listed`: its record has an app, which it gets when the app is
 *  made, before it is in Slack; that only stands in for a state that isn't read. */
export function inAnySlackWorkspace(
  view:
    | { status: 'ready'; slack: ConnectorBotSlackStateResponse }
    | { status: 'loading' | 'failed' },
  listed: boolean
): boolean {
  return view.status === 'ready'
    ? [view.slack, ...(view.slack.teams ?? [])].some((team) => team.state === 'installed')
    : listed
}

/** Where a setup opened now begins; null: today's way. */
export function slackOrcaStart(
  state: ConnectorBotSlackStateResponse,
  teamId: string,
  botId?: string
): SlackOrcaStep | SlackAddingStep | LostStep | null {
  // While Orca still adds the bot it reads the same way, so only once that ended.
  const ended = state.viaOrca?.some((entry) => entry.teamId === teamId && entry.step === 'ready')
  // grant_expired: the same, for someone who never needed a token.
  if (ended && ['uncertain', 'grant_expired'].includes(slackTeamState(state, teamId).state)) {
    return { kind: 'uncertain', teamId }
  }
  const orca = slackOrcaWorkspace(state, teamId)
  if (!orca) {
    return null
  }
  const { teamId: id, teamName, step } = orca
  if (step === 'ready' || step === 'adding') {
    return { kind: 'adding', teamId: id }
  }
  const left = botId === undefined ? undefined : reached.get(reachedKey(botId, id))?.screen
  const screen = step === 'allow' ? 'already' : screenNow(left ?? 'unopened', state, id)
  return { kind: 'orca', teamId: id, teamName, screen, link: null }
}

/** Slack's answer to a setup was a page to approve Orca on: what to say before it opens. */
function slackOrcaLinkScreen(
  teamId: string,
  { botId, before, orca, unasked }: Pick<SettleOptions, 'botId' | 'before' | 'orca' | 'unasked'>
): SlackOrcaScreen {
  if (orca) {
    return before ? screenNow(orca.screen, before, teamId) : orca.screen
  }
  const place = before?.viaOrca?.find((entry) => entry.teamId === teamId)?.step
  if (unasked) {
    // The cloud says a cancelled approval as `adding`, so that Orca asks again.
    return place === 'adding' ? 'declined' : 'unopened'
  }
  const left = reached.get(reachedKey(botId, teamId))?.screen === 'first'
  return before &&
    (place === undefined || left) &&
    slackTeamState(before, teamId).state === 'not_created'
    ? screenNow('first', before, teamId)
    : 'unopened'
}

/** The step once Slack's page was asked for; one that didn't open keeps its link, to press again. */
export function slackOrcaOpened(
  botId: string,
  step: SlackOrcaStep,
  opened: boolean
): SlackOrcaStep {
  if (opened) {
    if (step.link) {
      setReached(botId, step.teamId, step.link.attempt, 'waiting')
    }
    return { ...step, screen: 'waiting', link: null }
  }
  return step.screen === 'waiting' ? { ...step, screen: 'unopened' } : step
}

/** What a setup waiting for Orca's approval shows on the newest state; adding: send it again. */
export function slackOrcaShown(
  from: SlackOrcaStep,
  state: ConnectorBotSlackStateResponse | null
): SlackOrcaStep | SlackAddingStep | LostStep {
  const screen = state ? screenNow(from.screen, state, from.teamId) : from.screen
  const step = screen === from.screen ? from : { ...from, screen }
  const created = state !== null && slackTeamState(state, step.teamId).state === 'created'
  // A bot with an app gets a link when Orca's approval is gone: it stays until it is used.
  if (!state || step.busy || (step.link && created)) {
    return step
  }
  const next = slackOrcaStart(state, step.teamId)
  if (next && next.kind !== 'orca') {
    return next
  }
  const place = state.viaOrca?.find((entry) => entry.teamId === step.teamId)?.step
  return created && place !== 'waiting' && place !== 'allow'
    ? { kind: 'adding', teamId: step.teamId }
    : step
}

/** A refusal's reason that is Orca's own limit on bots it adds; connecting only this one still works. */
export function slackOrcaLimit(reason: string | undefined): boolean {
  return reason === 'too_many_new_bots' || reason === 'too_many_bots'
}

type SettleOptions = {
  botId: string
  /** The bot's Slack as last read before this setup; null: not read. */
  before: ConnectorBotSlackStateResponse | null
  /** The step whose button was pressed. */
  orca?: SlackOrcaStep
  current: () => boolean
  onAdding: () => void
  /** Nobody pressed, so a link is not opened. */
  unasked?: true
  press?: SlackAdminPress
}

/** Sends a setup until it settles: again while Orca adds this bot, or another one before it. The next
 *  step, or today's link to open; null once `current` says nobody waits for it. */
export async function settleSlackSetup(
  teamId: string,
  send: () => Promise<BotSlackResult<ConnectorBotSlackViaOrcaResponse>>,
  options: SettleOptions
): Promise<
  | { step: SlackOrcaStep | OwnApprovalStep | { kind: 'installed'; teamId: string } }
  | { step: SlackAdminStep }
  | { app: ConnectorBotSlackAppResponse }
  | Extract<BotSlackResult<never>, { ok: false }>
  | null
> {
  const attempt = ++attempts
  const until = Date.now() + ADDING_POLL_FOR_MS
  while (options.current()) {
    const result = await send()
    const link = result.ok && 'state' in result.value && result.value.state === 'allow'
    const screen = link ? slackOrcaLinkScreen(teamId, options) : null
    if (screen) {
      // Also for a setup closed meanwhile: this link's page never opened.
      setReached(options.botId, teamId, attempt, screen === 'waiting' ? 'unopened' : screen)
    }
    if (!options.current()) {
      return null
    }
    if (!result.ok) {
      return result
    }
    const { value } = result
    if (!('state' in value)) {
      if (value.adminApproval) {
        const approval = value.adminApproval
        const checked = options.press === 'check' && approval === 'requested'
        return { step: { kind: 'admin', teamId, approval, ...(checked ? { checked } : {}) } }
      }
      return options.unasked ? { step: ownApproval(teamId) } : { app: value }
    }
    if (value.state === 'installed') {
      return { step: { kind: 'installed', teamId } }
    }
    if (value.state === 'allow' && screen) {
      const teamName = options.orca?.teamName
      return { step: { kind: 'orca', teamId, teamName, screen, link: { ...value, attempt } } }
    }
    if (Date.now() >= until) {
      return { ok: false, error: NO_ANSWER }
    }
    options.onAdding()
    await new Promise((resolve) => setTimeout(resolve, ADDING_POLL_MS))
  }
  return null
}
