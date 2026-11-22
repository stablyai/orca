// C1: client <-> control plane wire for Orca Cloud Bots, `https://connector.orca.dev/v1/cloud-bots`
// (DESIGN 5.1): bots, grants, approvers, org settings, routes and setup. Policy is in cloud-bots-policy-wire.ts,
// conversations and Needs-you in cloud-bots-conversation-wire.ts, runs, tasks and inspection in
// cloud-bots-run-wire.ts.
//
// Rules for every cloud-bots wire file. Schemas only. Requests are strict and carry `v: 1`;
// responses are loose and their enums open, so an additive server change never breaks an older
// client. Permission evaluation, phase derivation and capability lists are the server's
// (`me.capabilities`, `run.phase`): clients render them. Imports zod and its siblings only
// (cloud-bots-wire-boundary.test.ts).
import * as z from 'zod'
import { AgentLoginView } from './cloud-bots-agent-login-wire'
import { PolicyInput, PolicyView } from './cloud-bots-policy-wire'
import {
  BotId,
  CLOUD_BOT_CAPABILITIES,
  Capability,
  EpochMs,
  GrantId,
  MeCapabilities,
  RequestId,
  RouteId,
  UserId,
  WireVersion,
  openEnum
} from './cloud-bots-wire-primitives'

// ---------------------------------------------------------------------------------------------
// Grants and routes
// ---------------------------------------------------------------------------------------------

export const GrantPrincipal = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('org_role'), ref: z.enum(['member', 'admin']) }),
  z.strictObject({ kind: z.literal('user'), ref: UserId })
])

export const GrantInput = z.strictObject({ principal: GrantPrincipal, capability: Capability })
export type GrantInput = z.infer<typeof GrantInput>

export const GrantView = z.looseObject({
  grantId: GrantId,
  principal: z.looseObject({ kind: openEnum(['org_role', 'user']), ref: z.string() }),
  capability: openEnum(CLOUD_BOT_CAPABILITIES),
  grantedByUserId: UserId,
  createdAt: EpochMs,
  /** Display name for a user principal, resolved by the server. */
  name: z.string().optional()
})
export type GrantView = z.infer<typeof GrantView>

export const ROUTE_SOURCES = ['orca', 'slack', 'linear', 'github', 'schedule'] as const
export const EventDisposition = z.enum(['react', 'context', 'ignore'])

export const RouteScope = z.discriminatedUnion('source', [
  z.strictObject({ source: z.literal('orca') }),
  z.strictObject({
    source: z.literal('slack'),
    teamId: z.string().min(1),
    appId: z.string().min(1),
    channelIds: z.array(z.string().min(1)).min(1).max(100)
  }),
  z.strictObject({
    source: z.literal('linear'),
    organizationId: z.string().min(1),
    teamKeys: z.array(z.string().min(1)).max(100)
  }),
  z.strictObject({
    source: z.literal('github'),
    repoId: z.number().int().positive(),
    events: z.array(z.string().min(1)).max(32)
  }),
  z.strictObject({ source: z.literal('schedule'), scheduleId: z.string().min(1) })
])

export const RouteInput = z.strictObject({
  scope: RouteScope,
  /** `{<eventKind>: react | context | ignore}` (DESIGN 4.2). */
  eventPolicy: z.record(z.string().min(1).max(64), EventDisposition),
  conversationMode: z.enum(['thread', 'new', 'single']),
  state: z.enum(['enabled', 'disabled'])
})

export const RouteView = z.looseObject({
  routeId: RouteId,
  source: openEnum(ROUTE_SOURCES),
  scope: z.looseObject({ source: z.string() }),
  eventPolicy: z.record(z.string(), z.string()),
  conversationMode: openEnum(['thread', 'new', 'single']),
  state: openEnum(['enabled', 'disabled']),
  createdAt: EpochMs,
  updatedAt: EpochMs
})
export type RouteView = z.infer<typeof RouteView>

// ---------------------------------------------------------------------------------------------
// Bots
// ---------------------------------------------------------------------------------------------

export const CLOUD_BOT_STATES = ['draft', 'enabled', 'paused', 'disabled', 'deleted'] as const
/** States a client may ask for in PATCH. `deleted` goes through DELETE. */
export const RequestedBotState = z.enum(['draft', 'enabled', 'paused', 'disabled'])

/** One holder of a capability in `effective.holders`. */
export const EffectiveHolder = z.looseObject({
  kind: openEnum(['org_role', 'user', 'requester']),
  /** `org_role`: member or admin. */
  ref: z.string().optional(),
  /** `user`. */
  userId: UserId.optional(),
  implicit: z.boolean(),
  /** What implies it: a capability, `role` or `run`. */
  via: z.string().optional()
})
export type EffectiveHolder = z.infer<typeof EffectiveHolder>

export const BotView = z.looseObject({
  botId: BotId,
  name: z.string(),
  handle: z.string().nullable().optional(),
  avatarRef: z.string().nullable().optional(),
  state: openEnum(CLOUD_BOT_STATES),
  /** Why a `paused` bot is paused; null otherwise. */
  /**
   * `setup_required`: an enabled bot's policy changed what Test setup checked, or a resume failed
   * the setup gate.
   */
  pauseReason: openEnum(['admin', 'agent_login_needed', 'admission', 'setup_required'])
    .nullable()
    .optional(),
  activePolicyRev: z.number().int().positive(),
  createdByUserId: UserId,
  createdAt: EpochMs,
  updatedAt: EpochMs
})
export type BotView = z.infer<typeof BotView>

export const BotSummary = BotView.extend({ me: MeCapabilities })
export type BotSummary = z.infer<typeof BotSummary>

export const BotNameInput = z.string().trim().min(1).max(80)

// GET /v1/cloud-bots
export const ListBotsResponse = z.looseObject({ bots: z.array(BotSummary) })

// POST /v1/cloud-bots
export const CreateBotRequest = z.strictObject({
  v: WireVersion,
  requestId: RequestId,
  name: BotNameInput,
  templateId: z.string().min(1).max(64).optional(),
  policy: PolicyInput,
  grants: z.array(GrantInput).max(200).optional()
})
export type CreateBotRequest = z.infer<typeof CreateBotRequest>
export const CreateBotResponse = z.looseObject({
  bot: BotView,
  policyRev: z.number().int().positive()
})

// GET /v1/cloud-bots/:botId
export const GetBotResponse = z.looseObject({
  bot: BotView,
  policy: PolicyView,
  grants: z.array(GrantView),
  /** Opaque version of the grant set, sent back as `expectedEtag`. */
  grantsEtag: z.string(),
  routes: z.array(RouteView),
  /** Present for an `agent_login` payer. */
  agentLogin: AgentLoginView.optional(),
  /** The agent CLIs this team can pick for the bot (DESIGN 13.20). Absent means `['claude']`. */
  availableHarnesses: z.array(openEnum(['claude', 'codex'])).optional(),
  effective: z.looseObject({
    botRunsOn: openEnum(['orca_cloud']),
    workersRunOn: openEnum(['orca_cloud']),
    /** Where the bot can be reached: one entry per enabled route. */
    reach: z.array(z.looseObject({ source: openEnum(ROUTE_SOURCES), label: z.string() })),
    /**
     * Who holds each capability, explicit grants first (`implicit: false`), then implied holders:
     * admins (configure, approve via `role`; operate, merge, inspect via `configure`), a configure
     * grant's principal, and the run requester (operate, `via: 'run'`). Computed by the server.
     */
    holders: z.record(z.string(), z.array(EffectiveHolder)).optional()
  }),
  me: MeCapabilities
})
export type GetBotResponse = z.infer<typeof GetBotResponse>

// PATCH /v1/cloud-bots/:botId
export const PatchBotRequest = z.strictObject({
  v: WireVersion,
  requestId: RequestId,
  expectedPolicyRev: z.number().int().positive(),
  name: BotNameInput.optional(),
  policy: PolicyInput.optional(),
  changeNote: z.string().max(500).optional(),
  state: RequestedBotState.optional()
})
export const PatchBotResponse = CreateBotResponse

// PATCH answers `409 merge_policy_unmet` when it turns merge on without the merge_policy step
// passing or without a GitHub repo admin.

// PUT /v1/cloud-bots/org-settings: org admins only, audited. The team "Block bot merges" switch
// (DESIGN 7.7); it never affects PR opening.
export const PutOrgSettingsRequest = z.strictObject({
  v: WireVersion,
  requestId: RequestId,
  blockBotMerges: z.boolean()
})
export const PutOrgSettingsResponse = z.looseObject({
  settings: z.looseObject({
    blockBotMerges: z.boolean(),
    setByUserId: UserId.nullable(),
    setAt: EpochMs.nullable(),
    /** The agent CLIs the team can run bots on (DESIGN 13.20). Absent means `['claude']`. */
    availableHarnesses: z.array(openEnum(['claude', 'codex'])).optional()
  })
})
// GET /v1/cloud-bots/org-settings: the team settings, for any member of the team (the switch is
// shown to all, editable by admins only).
export const GetOrgSettingsResponse = PutOrgSettingsResponse

// DELETE /v1/cloud-bots/:botId
export const MutationOnlyRequest = z.strictObject({ v: WireVersion, requestId: RequestId })
export const DeleteBotResponse = z.looseObject({ deleted: z.literal(true) })

// PUT /v1/cloud-bots/:botId/grants
export const PutGrantsRequest = z.strictObject({
  v: WireVersion,
  requestId: RequestId,
  expectedEtag: z.string().min(1).max(128),
  grants: z.array(GrantInput).max(200)
})
export const PutGrantsResponse = z.looseObject({
  grants: z.array(GrantView),
  etag: z.string()
})

// Setup checks
export const SETUP_STEP_IDS = [
  'repo_access',
  'exact_ref',
  'environment',
  /** The holder's agent login is usable (a 1-token probe through egress). */
  'agent_login',
  /** Team-key payers only: the admin confirmed a provider-side spend limit. */
  'spend_cap',
  'connector',
  'capacity',
  /** Merge when checks pass: the repo and base branch can hold it, and what it would wait on. */
  'merge_policy',
  /** `requireDifferentApprover`: the `orca/approval` check can be required on the base branch. */
  'approval_check',
  /** Advisory: the repo's CI doesn't run untrusted code with secrets on bot PRs. */
  'ci_isolation'
] as const
export const SetupStepId = z.enum(SETUP_STEP_IDS)

// POST /v1/cloud-bots/:botId/setup-checks
export const StartSetupChecksRequest = z.strictObject({
  v: WireVersion,
  requestId: RequestId,
  steps: z.array(SetupStepId).min(1).optional(),
  /** A team-key payer's admin confirms the provider-side spend limit (step `spend_cap`). */
  confirmProviderCap: z.boolean().optional()
})
export const StartSetupChecksResponse = z.looseObject({ checkId: z.string().min(1) })

// GET /v1/cloud-bots/:botId/setup-checks/:checkId
export const SetupCheckStep = z.looseObject({
  id: openEnum(SETUP_STEP_IDS),
  state: openEnum(['pending', 'running', 'passed', 'failed', 'skipped']),
  output: z.string().optional(),
  fixHint: z.string().optional(),
  retryable: z.boolean()
})
export const GetSetupChecksResponse = z.looseObject({
  state: openEnum(['running', 'passed', 'failed']),
  steps: z.array(SetupCheckStep),
  /** What the checks ran against: the baseline a fresh launch must reproduce. */
  baseline: z
    .looseObject({
      pinnedSha: z.string(),
      imageRevision: z.string().nullable(),
      environmentBuildId: z.string().nullable(),
      toolVersions: z.looseObject({ claude: z.string().optional(), git: z.string().optional() })
    })
    .nullable()
    .optional()
})

// POST /v1/cloud-bots/:botId/slack/apps
export const CreateSlackAppRequest = z.strictObject({
  v: WireVersion,
  requestId: RequestId,
  teamId: z.string().min(1).max(32)
})
export const CreateSlackAppResponse = z.looseObject({ installUrl: z.url() })

// PUT /v1/cloud-bots/:botId/routes/:routeId
export const PutRouteRequest = RouteInput.extend({ v: WireVersion, requestId: RequestId })
export const PutRouteResponse = z.looseObject({ route: RouteView })
