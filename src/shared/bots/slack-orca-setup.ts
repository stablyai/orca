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

/** Slack asks about Orca, once for the workspace. */
export type SlackOrcaStep = {
  kind: 'orca'
  teamId: string
  teamName?: string
  /** Someone of theirs allowed it already, and this person hasn't been sent to Slack. */
  already: boolean
  /** Slack's page, until it is opened. */
  link: { authorizeUrl: string; expiresAt: number } | null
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
  /** Asking them. */
  busy?: true
  /** The computer's Orca account that asks: the next ones are refused under another. */
  accountId?: string
}

const ADDING_POLL_MS = 3_000
// Longer than the cloud takes to add a bot, even one whose adding broke off.
const ADDING_POLL_FOR_MS = 5 * 60_000
const NO_ANSWER = 'slack_unavailable'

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

/** Where a setup opened now begins; null: today's way. */
export function slackOrcaStart(
  state: ConnectorBotSlackStateResponse,
  teamId: string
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
  return step === 'ready' || step === 'adding'
    ? { kind: 'adding', teamId: id }
    : { kind: 'orca', teamId: id, teamName, already: step === 'allow', link: null }
}

/** What a setup waiting for Orca's approval shows on the newest state; adding: send it again. */
export function slackOrcaShown(
  step: SlackOrcaStep,
  state: ConnectorBotSlackStateResponse | null
): SlackOrcaStep | SlackAddingStep | LostStep {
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

// One check is three calls at Slack, each allowed 20 times a minute for everyone in the workspace.
const ADMIN_CHECK_MS = 30_000
const ADMIN_RETURN_GAP_MS = 5_000

/** Slack doesn't report an admin's answer: checks for it while Orca is in sight, and on a return to it.
 *  Returns the stop. */
export function followSlackAdmin(
  check: () => Promise<void>,
  visible: () => boolean,
  onReturn: (returned: () => void) => () => void
): () => void {
  let last = Date.now()
  let since = last
  let timer = setTimeout(run, ADMIN_CHECK_MS)
  function run(): void {
    const late = Date.now() - since >= 10 * 60_000
    timer = setTimeout(run, late ? 4 * ADMIN_CHECK_MS : ADMIN_CHECK_MS)
    if (visible()) {
      last = Date.now()
      void check()
    }
  }
  const stopReturns = onReturn(() => {
    since = Date.now()
    clearTimeout(timer)
    timer = setTimeout(run, Math.max(0, last + ADMIN_RETURN_GAP_MS - since))
  })
  return () => {
    clearTimeout(timer)
    stopReturns()
  }
}

/** The step's request that waits for an admin, if it is one. */
export const slackAdminAsked = (step: { kind: string } | SlackAdminStep): Partial<SlackAdminStep> =>
  'approval' in step && step.approval === 'requested' ? step : {}

/** Whether a failed check is worth another one: the network, a server or the computer is away. */
export const slackErrorPasses = (error: string): boolean =>
  [NO_ANSWER, 'rate_limited', 'host_offline', 'cloud_unreachable', 'cloud_error'].includes(error)

/** Sends a setup until it settles: again while Orca adds this bot, or another one before it. The next
 *  step, or today's link to open; null once `current` says nobody waits for it. */
export async function settleSlackSetup(
  teamId: string,
  send: () => Promise<BotSlackResult<ConnectorBotSlackViaOrcaResponse>>,
  /** `unasked`: nobody pressed, so a link is not opened. */
  options: { current: () => boolean; onAdding: () => void; unasked?: true }
): Promise<
  | { step: SlackOrcaStep | OwnApprovalStep | { kind: 'installed'; teamId: string } }
  | { step: SlackAdminStep }
  | { app: ConnectorBotSlackAppResponse }
  | Extract<BotSlackResult<never>, { ok: false }>
  | null
> {
  const until = Date.now() + ADDING_POLL_FOR_MS
  while (options.current()) {
    const result = await send()
    if (!options.current()) {
      return null
    }
    if (!result.ok) {
      return result
    }
    const { value } = result
    if (!('state' in value)) {
      if (value.adminApproval) {
        const { adminApproval: approval, accountId } = value
        return { step: { kind: 'admin', teamId, approval, accountId } }
      }
      return options.unasked ? { step: ownApproval(teamId) } : { app: value }
    }
    if (value.state === 'installed') {
      return { step: { kind: 'installed', teamId } }
    }
    if (value.state === 'allow') {
      return { step: { kind: 'orca', teamId, already: false, link: value } }
    }
    if (Date.now() >= until) {
      return { ok: false, error: NO_ANSWER }
    }
    options.onAdding()
    await new Promise((resolve) => setTimeout(resolve, ADDING_POLL_MS))
  }
  return null
}
