// C1: runs, tasks, attempts, workspaces, publications, inspection and workspace access
// (DESIGN 5.1 "Runs and tasks" and "Inspection and workspace access"). Same rules as
// cloud-bots-wire.ts: schemas only, strict requests with `v: 1`, loose responses with open enums.
// `phase` and `me.capabilities` are computed by the server (DESIGN 3.1).
import * as z from 'zod'
import {
  ArtifactId,
  AttemptId,
  BotId,
  ConversationId,
  EpochMs,
  GitRef,
  GitSha,
  MeCapabilities,
  PublicationId,
  RequestId,
  RunId,
  Sha256Hex,
  TaskKey,
  TurnId,
  UserId,
  WireVersion,
  WorkspaceId,
  openEnum
} from './cloud-bots-wire-primitives'

export const RUN_PHASES = [
  'queued',
  'provisioning',
  'working',
  'waiting_capacity',
  'waiting_host',
  'needs_you',
  'publishing',
  'finished',
  'failed',
  'stopped',
  'delivery_failed'
] as const
export const TERMINAL_RUN_PHASES = ['finished', 'failed', 'stopped', 'delivery_failed'] as const

/** `capacity | budget | question | review | no_reviewer | blocker | task:<key> | host` (DESIGN 3.1). */
export const WaitReason = z
  .string()
  .regex(
    /^(capacity|budget|question|review|no_reviewer|blocker|host|task:[a-z0-9][a-z0-9-]{0,47})$/
  )
  .catch('unknown')

export const TASK_STATES = [
  'planned',
  'ready',
  'dispatched',
  'running',
  'succeeded',
  'no_code',
  'blocked',
  'failed',
  'cancelled'
] as const
export const ATTEMPT_STATES = [
  'requested',
  'accepted',
  'provisioning',
  'running',
  'reporting',
  'succeeded',
  'failed',
  'timed_out',
  'cancelled',
  'lost'
] as const
export const PUBLICATION_STATES = [
  'claimed',
  'writing',
  'created',
  'updated',
  'existing',
  'closed_existing',
  'head_mismatch',
  'fenced',
  'uncertain'
] as const

export const RunSummary = z.looseObject({
  runId: RunId,
  botId: BotId,
  botName: z.string().optional(),
  conversationId: ConversationId,
  source: openEnum(['orca', 'slack', 'linear', 'github', 'schedule']),
  phase: openEnum(RUN_PHASES),
  waitReason: WaitReason.nullable().optional(),
  requesterUserId: UserId,
  repoFullName: z.string(),
  baseRef: z.string(),
  title: z.string().optional(),
  outcomeSummary: z.string().nullable().optional(),
  /** True when the caller has a Needs-you item in this run. */
  needsMe: z.boolean().optional(),
  /** "Self-reviewed (team setting)" is shown when true. */
  selfReviewAllowed: z.boolean().optional(),
  createdAt: EpochMs,
  updatedAt: EpochMs,
  finishedAt: EpochMs.nullable().optional()
})
export type RunSummary = z.infer<typeof RunSummary>

export const TaskView = z.looseObject({
  taskKey: TaskKey,
  title: z.string(),
  kind: openEnum(['code', 'integration', 'readonly']),
  dependsOn: z.array(TaskKey),
  state: openEnum(TASK_STATES),
  currentAttemptNo: z.number().int().nonnegative(),
  acceptedCommitSha: GitSha.nullable().optional(),
  result: z
    .looseObject({
      summary: z.string().optional(),
      tests: z.looseObject({ passed: z.boolean(), command: z.string().optional() }).optional()
    })
    .nullable()
    .optional(),
  createdAt: EpochMs,
  settledAt: EpochMs.nullable().optional()
})
export type TaskView = z.infer<typeof TaskView>

export const AttemptView = z.looseObject({
  attemptId: AttemptId,
  taskKey: TaskKey.nullable().optional(),
  turnId: TurnId.nullable().optional(),
  role: openEnum(['worker', 'lead']),
  attemptNo: z.number().int().positive(),
  state: openEnum(ATTEMPT_STATES),
  imageRevision: z.string().nullable().optional(),
  toolVersions: z.record(z.string(), z.string()).nullable().optional(),
  environmentBuildId: z.string().nullable().optional(),
  commitSha: GitSha.nullable().optional(),
  failure: z.looseObject({ code: z.string(), message: z.string() }).nullable().optional(),
  createdAt: EpochMs,
  startedAt: EpochMs.nullable().optional(),
  endedAt: EpochMs.nullable().optional()
})
export type AttemptView = z.infer<typeof AttemptView>

export const WorkspaceView = z.looseObject({
  workspaceId: WorkspaceId,
  taskKey: TaskKey,
  workRef: GitRef,
  publishedRef: GitRef,
  workHeadSha: GitSha.nullable().optional(),
  writer: z.looseObject({
    holder: openEnum(['bot', 'human', 'none']),
    userId: UserId.nullable().optional(),
    generation: z.number().int().positive()
  }),
  takeoverState: openEnum(['none', 'fencing', 'active']),
  pushFrozen: z.boolean(),
  retention: z.looseObject({
    intent: openEnum(['keep_asleep', 'reconstructable', 'destroy']),
    until: EpochMs.nullable().optional()
  }),
  /** "Original workspace", or "Rebuilt from commit <sha>" when only a reconstruction is possible. */
  allocation: openEnum(['original', 'reconstruct', 'none']).optional()
})
export type WorkspaceView = z.infer<typeof WorkspaceView>

export const PublicationView = z.looseObject({
  publicationId: PublicationId,
  runId: RunId,
  taskKey: TaskKey,
  prKey: z.string(),
  opKey: z.string(),
  state: openEnum(PUBLICATION_STATES),
  prNumber: z.number().int().positive().nullable().optional(),
  /** Shown only to authorized readers; never sent to Slack (DESIGN 4.2). */
  prUrl: z.url().nullable().optional(),
  headSha: GitSha.optional(),
  createdAt: EpochMs,
  updatedAt: EpochMs
})
export type PublicationView = z.infer<typeof PublicationView>

export const UsageView = z.looseObject({
  computeMs: z.number().nonnegative(),
  modelUsdMicros: z.number().nonnegative(),
  modelInputTokens: z.number().nonnegative(),
  modelOutputTokens: z.number().nonnegative()
})

export const ProvenanceView = z.looseObject({
  source: openEnum(['orca', 'slack', 'linear', 'github', 'schedule']),
  policyRev: z.number().int().positive(),
  repoFullName: z.string(),
  baseRef: z.string(),
  baseSha: GitSha
})

// GET /v1/cloud-bots/runs?botId&phase&needsMe&before&limit
export const ListRunsQuery = z.strictObject({
  botId: z.string().optional(),
  phase: z.enum(RUN_PHASES).optional(),
  needsMe: z.enum(['1', 'true']).optional(),
  before: z.coerce.number().int().nonnegative().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional()
})
export const ListRunsResponse = z.looseObject({
  runs: z.array(RunSummary),
  nextBefore: EpochMs.nullable()
})

// GET /v1/cloud-bots/runs/:runId
export const RunDetail = RunSummary.extend({
  policyRev: z.number().int().positive(),
  baseSha: GitSha,
  tasks: z.array(TaskView),
  attempts: z.array(AttemptView),
  workspaces: z.array(WorkspaceView),
  // Approval views live in cloud-bots-wire.ts; kept loose here so the run wire has no cycle.
  approvals: z.array(
    z.looseObject({ approvalId: z.string(), kind: z.string(), state: z.string() })
  ),
  publications: z.array(PublicationView),
  usage: UsageView,
  provenance: ProvenanceView,
  stop: z.looseObject({ requestedAt: EpochMs, requestedByUserId: UserId }).nullable().optional(),
  cleanupState: z.string().optional(),
  meteringState: z.string().optional(),
  me: MeCapabilities
})
export type RunDetail = z.infer<typeof RunDetail>

const MutationOnly = z.strictObject({ v: WireVersion, requestId: RequestId })

// POST /v1/cloud-bots/runs/:runId/stop
export const StopRunRequest = MutationOnly
export const StopRunResponse = z.looseObject({ run: RunSummary })

// POST /v1/cloud-bots/runs/:runId/tasks/:taskKey/retry
export const RetryTaskRequest = z.strictObject({
  v: WireVersion,
  requestId: RequestId,
  /** The attempt number the caller saw; the server CASes on it (`attempt_seen_mismatch`). */
  seenAttemptNo: z.number().int().nonnegative()
})
export const RetryTaskResponse = z.looseObject({ task: TaskView })

// POST .../tasks/:taskKey/takeover
export const TakeoverRequest = MutationOnly
export const TakeoverResponse = z.looseObject({
  workspace: z.looseObject({
    takeoverState: openEnum(['fencing', 'active']),
    writerGeneration: z.number().int().positive()
  })
})

// POST .../tasks/:taskKey/handback
export const HandbackRequest = z.strictObject({
  v: WireVersion,
  requestId: RequestId,
  expectedWriterGeneration: z.number().int().positive()
})
export const HandbackResponse = z.looseObject({ workspace: WorkspaceView })

// ---------------------------------------------------------------------------------------------
// Inspection (read-only, committed objects only) and workspace access
// ---------------------------------------------------------------------------------------------

/** `sha` must be one of the task's work head, approved or published SHAs. */
export const InspectQuery = z.strictObject({
  sha: GitSha,
  path: z.string().max(4_096).optional()
})

// GET .../tasks/:taskKey/inspect/tree?sha&path
export const InspectTreeResponse = z.looseObject({
  sha: GitSha,
  path: z.string(),
  entries: z.array(
    z.looseObject({
      name: z.string(),
      path: z.string(),
      type: openEnum(['blob', 'tree', 'commit', 'symlink']),
      size: z.number().int().nonnegative().optional()
    })
  ),
  truncated: z.boolean()
})

// GET .../tasks/:taskKey/inspect/blob?sha&path
export const InspectBlobResponse = z.looseObject({
  sha: GitSha,
  path: z.string(),
  size: z.number().int().nonnegative(),
  encoding: openEnum(['utf8', 'base64']),
  content: z.string(),
  truncated: z.boolean()
})

// GET .../tasks/:taskKey/review-diff
export const ReviewDiffResponse = z.looseObject({
  reviewId: z.string(),
  baseSha: GitSha,
  headSha: GitSha,
  diffSha256: Sha256Hex,
  filesChanged: z.number().int().nonnegative(),
  files: z.array(
    z.looseObject({
      path: z.string(),
      previousPath: z.string().optional(),
      status: openEnum([
        'added',
        'modified',
        'removed',
        'renamed',
        'copied',
        'changed',
        'unchanged'
      ]),
      additions: z.number().int().nonnegative(),
      deletions: z.number().int().nonnegative(),
      patch: z.string().optional()
    })
  ),
  artifactId: ArtifactId.optional()
})

// POST /v1/cloud-bots/runs/:runId/workspaces/:workspaceId/access
// Only an `operate` holder with an active takeover gets an assertion (DESIGN 4.4.5).
export const WorkspaceAccessRequest = z.strictObject({
  v: WireVersion,
  action: z.enum(['open', 'grant', 'wake', 'lease'])
})
export const WorkspaceAccessResponse = z.looseObject({
  assertion: z.string().min(1),
  expiresAt: EpochMs,
  /** The bot-class sandbox the assertion is bound to. */
  sandboxId: z.string().optional()
})
