// C1: runs, tasks, attempts, workspaces, publications, inspection and workspace access
// (DESIGN 5.1 "Runs and tasks" and "Inspection and workspace access"). Same rules as
// cloud-bots-wire.ts: schemas only, strict requests with `v: 1`, loose responses with open enums.
// `phase` and `me.capabilities` are computed by the server (DESIGN 3.1).
import * as z from 'zod'
import {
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
  TaskKey,
  TurnId,
  UserId,
  WireVersion,
  WorkspaceId,
  openEnum
} from './cloud-bots-wire-primitives'
import { RunArtifactView, WorkspaceLastStart } from './cloud-bots-artifact-wire'
import { MergeIntentView } from './cloud-bots-merge-wire'
import { WaitReason } from './cloud-bots-wait-reason-wire'

export const RUN_PHASES = [
  'queued',
  'provisioning',
  'working',
  'waiting_capacity',
  'waiting_host',
  'needs_you',
  'publishing',
  /** `approval_required`: the PR waits on its approver (wait reason `review`, DESIGN 13.17). */
  'waiting_review',
  /** Merge when green: the PR is open and armed, waiting on branch protection (DESIGN 7.6). */
  'waiting_merge',
  'finished',
  'failed',
  'stopped',
  'delivery_failed'
] as const
export const TERMINAL_RUN_PHASES = ['finished', 'failed', 'stopped', 'delivery_failed'] as const

// The wait reasons and their schema live in cloud-bots-wait-reason-wire.ts.
export { PUBLISH_WAIT_CODES, WAIT_REASONS, WaitReason } from './cloud-bots-wait-reason-wire'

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
  /**
   * How a finished run ended (DESIGN 13.19, cloud_bot_runs.outcome): `review_window_ended` is "Orca
   * stopped watching this PR; it's still open" (14 days without activity); `pr_closed` is closed
   * without merge. `outcomeSummary` is the lead's own text.
   */
  outcome: openEnum([
    'merged',
    'pr_closed',
    'review_window_ended',
    'stopped',
    'failed',
    'completed'
  ])
    .nullable()
    .optional(),
  /** The agent CLI and model the run uses, from its pinned policy (DESIGN 13.20). */
  harness: z.looseObject({ agent: openEnum(['claude', 'codex']), model: z.string() }).optional(),
  /** `waiting_review`: when Orca stops watching the open PR unless something happens first. */
  reviewWindowEndsAt: EpochMs.nullable().optional(),
  /** True when the caller has a Needs-you item in this run. */
  needsMe: z.boolean().optional(),
  /** `off` when the request said pr=off. */
  publishOverride: openEnum(['off']).nullable().optional(),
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
  allocation: openEnum(['original', 'reconstruct', 'none']).optional(),
  /** The latest attempt's start: original disk, rebuilt from the work ref, or fresh. */
  lastStart: WorkspaceLastStart.nullable().optional(),
  /** When the kept disk is deleted; null when none is kept. */
  diskUntil: EpochMs.nullable().optional(),
  /**
   * One entry per takeover whose old disk is kept read-only after a forced handback, so its owner
   * can recover unpushed work (DESIGN 13.19, WS-14).
   */
  handbackSaved: z
    .array(
      z.looseObject({
        /** The old allocation kept read-only; null once it's gone. */
        sandboxId: z.string().nullable(),
        retainUntil: EpochMs.nullable(),
        writerGeneration: z.number().int().positive().nullable(),
        dirtyFiles: z.number().int().nonnegative().nullable(),
        unpushedCommits: z.number().int().nonnegative().nullable(),
        at: EpochMs.nullable(),
        /** Whose takeover it was: the only person shown the saved work. */
        userId: UserId.nullable(),
        dismissedAt: EpochMs.nullable().optional(),
        /** Legacy shape only: the local ref and commit the work was saved to. */
        ref: z.string().optional(),
        sha: GitSha.optional()
      })
    )
    .optional()
})
export type WorkspaceView = z.infer<typeof WorkspaceView>

export const PublicationView = z.looseObject({
  publicationId: PublicationId,
  runId: RunId,
  taskKey: TaskKey,
  prKey: z.string(),
  opKey: z.string(),
  state: openEnum(PUBLICATION_STATES),
  /** `auto` (no approval click) or `approval` (DESIGN 7.6). */
  trigger: openEnum(['auto', 'approval']).optional(),
  prState: openEnum(['draft', 'ready']).optional(),
  /** Merge intents on this PR, newest first (DESIGN 7.6). */
  mergeIntents: z.array(MergeIntentView).optional(),
  prNumber: z.number().int().positive().nullable().optional(),
  /** Shown only to authorized readers; never sent to Slack (DESIGN 4.2). */
  prUrl: z.url().nullable().optional(),
  headSha: GitSha.optional(),
  /** The PR's repository (`owner/repo`): a multi-repo bot's task has one PR per changed repo. */
  repoFullName: z.string().optional(),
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
  /** null until the dispatcher pins it. */
  baseSha: GitSha.nullable()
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
  /** null until the dispatcher pins it, before the first dispatch. */
  baseSha: GitSha.nullable(),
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
  /** Who pays for the run's model calls, disclosed wherever the payer appears (DESIGN 6.5.1). */
  payer: z
    .looseObject({
      kind: openEnum(['agent_login', 'bot_secret']),
      agent: z.string().optional(),
      holderUserId: UserId.optional(),
      holderName: z.string().optional()
    })
    .optional(),
  stop: z.looseObject({ requestedAt: EpochMs, requestedByUserId: UserId }).nullable().optional(),
  artifacts: z.array(RunArtifactView).optional(),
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
  seenAttemptNo: z.number().int().nonnegative(),
  /**
   * Continue the run's published task with these instructions (DESIGN 13.17): allowed only on the
   * run's latest published task, which may be `succeeded`. Errors: 400 invalid_request with reason
   * `not_published_task` (another task, or nothing published yet); 409 attempt_seen_mismatch,
   * taken_over, run_stopped or run_finished; 503 admission_closed.
   */
  instructions: z.string().trim().min(1).max(4_000).optional()
})
export const RetryTaskResponse = z.looseObject({ task: TaskView })

// POST .../tasks/:taskKey/publish: publish now (an approver on an approval_required bot, or a
// retry of an auto publication). Answers with the publication it claimed or found.
export const PublishTaskRequest = MutationOnly
// 202 `{state:'reviewing'}` while the broker review runs first; 200 `{publication}` when a
// publication for the head already exists (DESIGN 7.1).
export const PublishTaskResponse = z.looseObject({
  publication: PublicationView.optional(),
  state: openEnum(['reviewing']).optional()
})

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
