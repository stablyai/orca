// C1: the bot's agent login, the member whose linked Claude or Codex login a cloud bot runs on
// (DESIGN 6.5.1, 5.1). Consent belongs to the member: only they can make themselves the holder.
// An admin can designate someone, but that only sends an invitation, and the current holder stays
// until the invitee accepts. Rules: see cloud-bots-wire.ts.
import * as z from 'zod'
import { AGENT_LOGIN_AGENTS, AgentLoginAgent } from './cloud-bots-policy-wire'
import { EpochMs, RequestId, UserId, WireVersion, openEnum } from './cloud-bots-wire-primitives'

export const CREDENTIAL_HOLDER_STATES = [
  'active',
  'withdrawn',
  'member_removed',
  'login_unavailable'
] as const

/** Shown wherever the payer appears: settings, run detail, Needs-you and the takeover banner. */
export const CredentialHolderView = z.looseObject({
  userId: UserId,
  name: z.string(),
  agent: openEnum(AGENT_LOGIN_AGENTS),
  state: openEnum(CREDENTIAL_HOLDER_STATES),
  consentedAt: EpochMs,
  consentRev: z.number().int().positive(),
  designatedByUserId: UserId,
  stateAt: EpochMs
})
export type CredentialHolderView = z.infer<typeof CredentialHolderView>

export const AgentLoginInvitationView = z.looseObject({
  userId: UserId,
  name: z.string(),
  agent: openEnum(AGENT_LOGIN_AGENTS),
  invitedByUserId: UserId,
  invitedAt: EpochMs,
  expiresAt: EpochMs.nullable().optional()
})

/** The bot's agent-login state, on `GET /v1/cloud-bots/:botId`. Absent for a `bot_secret` payer. */
export const AgentLoginView = z.looseObject({
  holder: CredentialHolderView.nullable(),
  invitation: AgentLoginInvitationView.nullable().optional()
})

// PUT /v1/cloud-bots/:botId/agent-login: the caller becomes the holder and consents. Needs `ask`
// and an active agent credential for `agent`.
export const PutAgentLoginRequest = z.strictObject({
  v: WireVersion,
  requestId: RequestId,
  agent: AgentLoginAgent
})
export const PutAgentLoginResponse = z.looseObject({ holder: CredentialHolderView })

// POST /v1/cloud-bots/:botId/agent-login/designate: admins only. Returns an invitation the member
// accepts through PUT .../agent-login.
export const DesignateAgentLoginRequest = z.strictObject({
  v: WireVersion,
  requestId: RequestId,
  userId: UserId,
  agent: AgentLoginAgent
})
export const DesignateAgentLoginResponse = z.looseObject({ invitation: AgentLoginInvitationView })

// DELETE /v1/cloud-bots/:botId/agent-login {v, requestId}: the holder withdraws. The bot pauses
// with `agent_login_needed`.
export const WithdrawAgentLoginResponse = z.looseObject({ withdrawn: z.literal(true) })
