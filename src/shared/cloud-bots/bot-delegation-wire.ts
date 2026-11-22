// C1d: personal and paired delegation (DESIGN 4.4.7), Sandbox Control `/v1/bot-workers/*`.
// A desktop's own orchestration sends one worker task to Orca Cloud as the signed-in user. Sandbox
// Control reads this file through cloud/desktop-source-revision. Schemas only; imports zod and its
// siblings only. Strict requests with `v: 1`, loose responses with open enums.
//
// Flow: reserve locally, then PUT the attempt (idempotent; a crash after D1 accepted it re-sends the
// same PUT). On reconnect, list `unconsumed=1&consumer=<installationId>`, settle locally in one
// transaction, then `consume {generation}` until acknowledged. Only the recorded consumer may consume.
import * as z from 'zod'
import {
  DelegationAttemptId,
  EpochMs,
  GitSha,
  MachineSize,
  RequestId,
  WireVersion,
  openEnum
} from './cloud-bots-wire-primitives'

/** The desktop installation that owns an attempt's result. */
export const DelegationConsumer = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/)

export const DELEGATION_ATTEMPT_STATES = [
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

// PUT /v1/bot-workers/attempts/:attemptId   (201 created, 200 replay)
export const PutDelegationAttemptRequest = z.strictObject({
  v: WireVersion,
  requestId: RequestId,
  consumer: DelegationConsumer,
  /** The local dispatch's consumer generation, echoed back on consume. */
  consumerGeneration: z.number().int().nonnegative(),
  /** The local run and task this worker serves, opaque to Sandbox Control. */
  originRun: z.strictObject({
    runRef: z.string().min(1).max(128),
    taskRef: z.string().min(1).max(128)
  }),
  repo: z.strictObject({
    url: z.url(),
    /** Exact commit; there is no branch fallback (`ref_unreachable`). */
    ref: GitSha
  }),
  environment: z.strictObject({
    environmentId: z.string().min(1).max(128),
    buildId: z.string().min(1).max(128).optional()
  }),
  machineSize: MachineSize,
  agent: z.strictObject({ id: z.literal('claude'), model: z.string().min(1).max(128) }),
  prompt: z.string().min(1).max(64_000),
  maxRuntimeMs: z
    .number()
    .int()
    .positive()
    .max(24 * 60 * 60 * 1000)
})
export type PutDelegationAttemptRequest = z.infer<typeof PutDelegationAttemptRequest>

export const DelegationResult = z.looseObject({
  outcome: openEnum(['succeeded', 'no_code', 'blocked', 'failed']),
  commitSha: GitSha.nullable().optional(),
  /** The branch the result was pushed to through the push gateway, when there is one. */
  workRef: z.string().nullable().optional(),
  summary: z.string().optional(),
  tests: z.looseObject({ passed: z.boolean(), command: z.string().optional() }).optional()
})

export const DelegationAttempt = z.looseObject({
  attemptId: DelegationAttemptId,
  state: openEnum(DELEGATION_ATTEMPT_STATES),
  consumer: DelegationConsumer,
  consumerGeneration: z.number().int().nonnegative(),
  /** null until consumed. */
  consumedGeneration: z.number().int().nonnegative().nullable(),
  sandboxId: z.string().nullable().optional(),
  result: DelegationResult.nullable().optional(),
  failure: z.looseObject({ code: z.string(), message: z.string() }).nullable().optional(),
  createdAt: EpochMs,
  updatedAt: EpochMs,
  finishedAt: EpochMs.nullable().optional()
})
export type DelegationAttempt = z.infer<typeof DelegationAttempt>

export const DelegationAttemptResponse = z.looseObject({ attempt: DelegationAttempt })

// GET /v1/bot-workers/attempts?unconsumed=1&consumer=<installationId>
export const ListDelegationAttemptsQuery = z.strictObject({
  unconsumed: z.literal('1').optional(),
  consumer: DelegationConsumer
})
export const ListDelegationAttemptsResponse = z.looseObject({
  attempts: z.array(DelegationAttempt),
  /** Attempts on this account recorded for another installation, counted only. */
  ownedElsewhere: z.number().int().nonnegative().optional()
})

// GET /v1/bot-workers/attempts/:attemptId -> DelegationAttemptResponse

// POST /v1/bot-workers/attempts/:attemptId/consume
// CAS on `consumed_generation`; a replay with the same generation acknowledges again.
export const ConsumeDelegationAttemptRequest = z.strictObject({
  v: WireVersion,
  requestId: RequestId,
  consumer: DelegationConsumer,
  generation: z.number().int().nonnegative()
})

// POST /v1/bot-workers/attempts/:attemptId/cancel
// Sticky: an unknown attempt id gets a tombstone, so a later PUT allocates nothing.
export const CancelDelegationAttemptRequest = z.strictObject({
  v: WireVersion,
  requestId: RequestId,
  consumer: DelegationConsumer,
  reason: z.string().min(1).max(200)
})
