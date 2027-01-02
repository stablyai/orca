import { lazyZodSchema } from './schema/lazy-zod-schema'
// Mirror of cloud/packages/connector-contract/src/slack-{grant,bot}-messages.ts for the desktop's reads.
import * as z from 'zod'
import { optionalConnectorAvatarUrl } from './connector-message-asker'
import type { BotMascotId } from './bot-avatar'

/** Slack's configuration refresh tokens; the cloud spends one at once and keeps only its rotation. */
export const SLACK_CONFIG_REFRESH_TOKEN_PREFIX = 'xoxe-'
export const SLACK_CONFIG_REFRESH_TOKEN_MAX_LENGTH = 2048

// Slack shows two tokens side by side; the access token is the one Orca can't keep using.
const SLACK_CONFIG_ACCESS_TOKEN_PREFIX = 'xoxe.xoxp-'
const TOKEN_SHAPE = /^[\w.-]+$/

/** What copied or pasted text is, when it is one of Slack's two configuration tokens. */
export function slackConfigTokenKind(text: string): 'refresh' | 'access' | null {
  const value = text.trim()
  if (!TOKEN_SHAPE.test(value)) {
    return null
  }
  if (value.startsWith(SLACK_CONFIG_ACCESS_TOKEN_PREFIX)) {
    return 'access'
  }
  return value.startsWith(SLACK_CONFIG_REFRESH_TOKEN_PREFIX) ? 'refresh' : null
}

// PUT `${bots}/<bot id>/avatar`: a mascot by id, or an upload's PNG (base64) and the version naming it.
export type ConnectorBotAvatarRequest =
  | { v: 1; kind: 'mascot'; id: BotMascotId }
  | { v: 1; kind: 'upload'; version: string; png: string }

export const ConnectorSlackGrantResponse = lazyZodSchema(() =>
  z.object({
    teamId: z.string().min(1)
  })
)

// Slack's install link for the bot's app; each one supersedes the last. `expiresAt` (ms) is when it
// stops working; an older cloud leaves it out.
export const ConnectorBotSlackAppResponse = lazyZodSchema(() =>
  z.object({
    appId: z.string().min(1),
    authorizeUrl: z.string().url(),
    expiresAt: z.number().int().positive().optional()
  })
)
export type ConnectorBotSlackAppResponse = z.infer<typeof ConnectorBotSlackAppResponse>

// The answer to a setup sent with `viaOrca: true`; without a `state`, today's install link. allow:
// Slack asks about Orca first, then the bot is added with nothing more to press. busy: another bot is
// being added and this one wasn't started, so ask again shortly. `adminApproval`, only for a setup sent
// with `adminRequest`: an admin has to approve this bot, and how far that is; one unknown here is as none.
// `appLimit`: the workspace has as many apps as its Slack plan allows.
export const ConnectorBotSlackViaOrcaResponse = lazyZodSchema(() =>
  z.union([
    z.discriminatedUnion('state', [
      z.object({
        state: z.literal('allow'),
        authorizeUrl: z.string().url(),
        expiresAt: z.number().int().positive()
      }),
      z.object({ state: z.literal('adding') }),
      z.object({ state: z.literal('busy') }),
      z.object({ state: z.literal('installed') })
    ]),
    ConnectorBotSlackAppResponse.extend({
      adminApproval: z.enum(['needed', 'requested', 'denied']).optional().catch(undefined),
      appLimit: z.literal(true).optional().catch(undefined)
    })
  ])
)
export type ConnectorBotSlackViaOrcaResponse = z.infer<typeof ConnectorBotSlackViaOrcaResponse>
/** offer: say whether an admin has to approve the bot. send: ask them now, too. */
export type SlackAdminRequest = 'offer' | 'send'

// A paired computer's one-time code that lets another signed-in Orca account create its bot's app.
export const ConnectorBotSlackHandOffResponse = lazyZodSchema(() =>
  z.object({
    code: z.string().min(1),
    expiresAt: z.number().int().positive()
  })
)
export type ConnectorBotSlackHandOffResponse = z.infer<typeof ConnectorBotSlackHandOffResponse>

// created: waits for its Install click or an admin's approval. uncertain: Slack may hold an app Orca
// has no secrets for; setting up again finishes it or makes a new one. grant_expired: as uncertain,
// with no grant left to continue.
export const ConnectorBotSlackState = lazyZodSchema(() =>
  z.discriminatedUnion('state', [
    z.object({ state: z.literal('not_created') }),
    z.object({ state: z.literal('uncertain'), teamId: z.string() }),
    z.object({ state: z.literal('grant_expired'), teamId: z.string() }),
    z.object({
      state: z.literal('created'),
      teamId: z.string(),
      appId: z.string(),
      // Why the last install link was refused; 'other_user': approved by a Slack user other than the
      // one whose token made the app. Any other value reads as none.
      oauthFailure: z.string().optional()
    }),
    z.object({
      state: z.literal('installed'),
      teamId: z.string(),
      appId: z.string(),
      botUserId: z.string(),
      installerUserId: z.string(),
      // Left out when Slack could not say, or by a cloud that predates them.
      teamName: z.string().optional(),
      installerName: z.string().optional(),
      // The app's manifest predates this cloud's: setting it up again adds the new scopes and events.
      updateNeeded: z.literal(true).optional(),
      // The app works as it is, yet predates permissions this cloud's manifest asks for: setting it up
      // again grants them. Offered, never asked for.
      updateAvailable: z.literal(true).optional(),
      // What messages typed at the bot's computer post as here, and a change waiting on the Slack
      // approval of whoever set it up; an older cloud leaves them out (no choice to offer).
      postAs: z.enum(['person', 'computer']).optional(),
      postAsPending: z.enum(['person', 'computer']).optional(),
      // What each choice shows as: the bot's account's Slack name and picture (left out without its
      // Slack link) and the computer's name as Orca shows it.
      poster: z
        .object({
          name: z.string(),
          avatarUrl: optionalConnectorAvatarUrl,
          // Left out by a cloud that predates it.
          userId: z.string().optional()
        })
        .optional(),
      computerName: z.string().optional(),
      /** The one Slack person the bot's account links there. Set by the host, never by the cloud. */
      owner: z
        .object({ userId: z.string(), name: z.string(), avatarUrl: optionalConnectorAvatarUrl })
        .optional(),
      /** The bot's account has no Slack person linked there, so the bot doesn't know its owner. */
      needsOwner: z.literal(true).optional().catch(undefined)
    })
  ])
)
export type ConnectorBotSlackState = z.infer<typeof ConnectorBotSlackState>

// GET `?team=`: that workspace's state, or with none the bot's first. `teams` lists every workspace's,
// from a cloud with `slack.teams`. `viaOrca`: workspaces where Orca is allowed once for all bots, and
// how far this bot is there; one this desktop can't read is as none.
export const ConnectorBotSlackStateResponse = lazyZodSchema(() =>
  ConnectorBotSlackState.and(
    z.object({
      teams: z.array(ConnectorBotSlackState).optional(),
      viaOrca: z
        .array(
          z.object({
            teamId: z.string(),
            teamName: z.string().optional(),
            step: z.enum(['allow', 'waiting', 'adding', 'ready'])
          })
        )
        .optional()
        .catch(undefined)
    })
  )
)
export type ConnectorBotSlackStateResponse = z.infer<typeof ConnectorBotSlackStateResponse>

/** The bot's Slack in one workspace; with no team, its first. An older cloud lists no teams. */
export function slackTeamState(
  slack: ConnectorBotSlackStateResponse,
  teamId: string | undefined
): ConnectorBotSlackState {
  if (teamId === undefined) {
    return slack
  }
  const listed = slack.teams?.find((team) => 'teamId' in team && team.teamId === teamId)
  return (
    listed ??
    ('teamId' in slack && slack.teamId === teamId ? slack : { state: 'not_created' as const })
  )
}

/** Slack's own link to an app's direct messages in its workspace: it opens the Slack app there. */
export function slackAppMessagesUrl(appId: string, teamId: string): string {
  return `https://slack.com/app_redirect?${new URLSearchParams({ app: appId, team: teamId }).toString()}`
}

export type SlackPostAs = 'person' | 'computer'

// POST `${bots}/<id>/slack/post-as`: applied at once (the setup's own pick, naming its install link's
// state), or an install link whoever set the bot up approves to apply it. `cancel` answers nothing.
export type ConnectorBotSlackPostAsRequest =
  | { v: 1; teamId: string; postAs: SlackPostAs; setupState?: string }
  | { v: 1; teamId: string; cancel: true }
export const ConnectorBotSlackPostAsResponse = lazyZodSchema(() =>
  z.union([z.object({ applied: z.literal(true) }), ConnectorBotSlackAppResponse])
)
export type ConnectorBotSlackPostAsResponse = z.infer<typeof ConnectorBotSlackPostAsResponse>

// GET `…/slack/members` with this also lists the workspace's other Orca bots (never this one) as app
// entries; the cloud ignores it before it knew the flag. Who can ask pickers leave it off.
export const slackMembersIncludeBots = (on?: boolean): string => (on ? '&includeBots=1' : '')

// The cloud's cap on one answer, which it doesn't report as incomplete.
const SLACK_MEMBERS_PER_ANSWER = 50

// complete is false when someone may be missing: the workspace is too large to read whole, or the answer is full.
export const ConnectorBotSlackMembersResponse = lazyZodSchema(() =>
  z
    .object({
      members: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          // Left out when they have none, or by a cloud that predates it.
          avatarUrl: optionalConnectorAvatarUrl,
          // Another Slack app's bot user, not a person; its name already says "(app)". Another Orca bot
          // only with includeBots.
          app: z.literal(true).optional().catch(undefined)
        })
      ),
      complete: z.boolean()
    })
    .transform((found) => ({
      ...found,
      complete: found.complete && found.members.length < SLACK_MEMBERS_PER_ANSWER
    }))
)
export type ConnectorBotSlackMembersResponse = z.infer<typeof ConnectorBotSlackMembersResponse>

// Same cap and token redaction as the cloud; control and bidi chars become spaces.
const MAX_SLACK_REFUSAL_DETAIL = 500
const SLACK_TOKEN_PATTERN = /\b(?:xox[a-z]|xapp|xwfp)[a-z0-9.]*-[A-Za-z0-9_-]+/gi

/** Sanitizes Slack's refusal reason before the UI shows it: control/bidi chars collapsed,
 *  Slack tokens redacted, capped at 500 chars; blank text becomes undefined. */
export function sanitizeSlackRefusalDetail(detail: string | undefined): string | undefined {
  if (!detail) {
    return undefined
  }
  const clean = detail
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029\s]+/gu, ' ')
    .trim()
    .replace(SLACK_TOKEN_PATTERN, '[token]')
    .slice(0, MAX_SLACK_REFUSAL_DETAIL)
    .trim()
  return clean || undefined
}

/** A Slack call's answer as the renderer sees it: the cloud's error code, or one of the desktop's.
 *  `detail`: Slack's own reason, only on slack_refused. */
export type BotSlackResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string; detail?: string }

/** Either an error code, a failed Slack call result, or a failed setup step. */
export type SlackErrorSource =
  | string
  | { readonly error: string; readonly detail?: string }
  | { readonly code: string; readonly detail?: string }

/** Unpacks a Slack error code and sanitized refusal reason from a code, failed result, or failed step. */
export function slackErrorParts(
  source: SlackErrorSource,
  detail?: string
): { code: string; detail?: string } {
  if (typeof source === 'string') {
    return { code: source, detail: sanitizeSlackRefusalDetail(detail) }
  }
  const code = 'error' in source ? source.error : source.code
  return { code, detail: sanitizeSlackRefusalDetail(source.detail ?? detail) }
}

// Codes whose own desktop/mobile copy already explains the failure, so any server message is ignored.
const FIXED_COPY_SLACK_ERRORS: ReadonlySet<string> = new Set([
  'invalid_request',
  'grant_expired',
  'rate_limited',
  'slack_unavailable',
  'unknown_bot',
  'wrong_workspace',
  'handoff_expired',
  'not_installed',
  'signed_out',
  'account_changed',
  'cloud_unreachable',
  'cloud_error'
])

/** Whether a Slack failure carries a sanitized cloud or Slack reason in `detail`. */
export function slackFailureCarriesDetail(code: string): boolean {
  return code.length > 0 && !FIXED_COPY_SLACK_ERRORS.has(code)
}

/** A failed cloud call: its code, else the desktop's; `message` is kept for slack_refused and
 *  unmapped cloud refusals such as other_host. */
export function slackCloudFailure(failure: {
  status: number | null
  error: string | null
  message?: string
}): Extract<BotSlackResult<never>, { ok: false }> {
  const error =
    failure.error ??
    (failure.status === null
      ? BOT_SLACK_DESKTOP_ERRORS.unreachable
      : BOT_SLACK_DESKTOP_ERRORS.failed)
  const detail = slackFailureCarriesDetail(error)
    ? sanitizeSlackRefusalDetail(failure.message)
    : undefined
  return detail ? { ok: false, error, detail } : { ok: false, error }
}

// Older services can take one request to check the workspace and one to remove it.
export const BOT_SLACK_REMOVE_TIMEOUT_MS = 45_000

/** A bare 404 on `${slack}/connect`: a cloud from before Sign in with Slack. */
export const BOT_SLACK_SIGN_IN_OFF = 'slack_sign_in_off'

/** The bot is in as many Slack workspaces as a hello carries. */
export const BOT_SLACK_WORKSPACE_LIMIT = 'slack_workspace_limit'

/** The desktop's own codes, beside the cloud's (grant_expired, unknown_bot, wrong_workspace, …). */
export const BOT_SLACK_DESKTOP_ERRORS = {
  signedOut: 'signed_out',
  unreachable: 'cloud_unreachable',
  failed: 'cloud_error'
} as const
