import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import * as z from 'zod'
import { OperationEffectFact, OperationEffectState } from '../v3/pipeline-operation-receipts'
import { ParallelBranchView, ParallelUnknownDisposition } from '../v3/pipeline-parallel-contracts'
import { PipelineResourceId, TargetPin } from '../v3/pipeline-v3-target'
import { PipelineV2Run } from './pipeline-v2-run-contracts'
import { pipelineV2Digest, pipelineV2Id, pipelineV2Revision } from './pipeline-v2-values'

export const PIPELINE_EVENT_STREAM_VERSION = 1
export const PIPELINE_EVENT_STREAM_CAPABILITY = 'pipeline-events@1'
export const PIPELINE_EVENT_STREAM_METHODS = {
  describe: 'pipeline.events.v1.describe',
  snapshot: 'pipeline.events.v1.snapshot',
  page: 'pipeline.events.v1.page',
  subscribe: 'pipeline.events.v1.subscribe',
  ack: 'pipeline.events.v1.ack'
} as const

export const PipelineEventScope = lazyZodSchema(() =>
  z.strictObject({
    hostId: pipelineV2Id,
    workspaceInstanceId: pipelineV2Id,
    runId: pipelineV2Id,
    streamGeneration: pipelineV2Revision.min(1)
  })
)

export const PipelineEventCursor = lazyZodSchema(() =>
  z.strictObject({
    scope: PipelineEventScope,
    sequence: pipelineV2Revision
  })
)

const terminalState = lazyZodSchema(() => z.enum(['completed', 'failed', 'cancelled']))
const activeState = PipelineV2Run.shape.state.exclude(['completed', 'failed'])
const runFields = {
  revision: pipelineV2Revision,
  stageId: pipelineV2Id,
  visitId: pipelineV2Id,
  invocationId: pipelineV2Id.optional()
}
const base = { schemaVersion: lazyZodSchema(() => z.literal(PIPELINE_EVENT_STREAM_VERSION)) }
const run = lazyZodSchema(() =>
  z.strictObject({ ...runFields, state: z.union([activeState, terminalState]) })
)

// The projection transaction deduplicates links before assigning stream sequence.
export const PipelineEventFactLink = lazyZodSchema(() =>
  z.strictObject({
    origin: pipelineV2Id,
    factId: pipelineV2Id,
    runId: pipelineV2Id,
    digest: pipelineV2Digest
  })
)

export const PipelineEventSourceOrigin = lazyZodSchema(() =>
  z.enum(['pipeline-operation-effects', 'resources', 'parallel'])
)

export const PipelineEventSourcePayload = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    OperationEffectFact.shape.payload.extend({ kind: z.literal('operation') }),
    z.strictObject({
      kind: z.literal('resource'),
      action: z.enum(['resource', 'cleanup']),
      state: z.enum([
        'held',
        'unknown',
        'released',
        'removed',
        'not_owned',
        'target_changed',
        'resource_conflict',
        'resource_claim_stale'
      ]),
      namespace: z.enum(TargetPin.options.map((option) => option.shape.namespace.value)),
      invocationId: PipelineResourceId,
      effectId: PipelineResourceId,
      attemptId: PipelineResourceId,
      outcome: OperationEffectState.optional()
    }),
    z.strictObject({
      kind: z.literal('parallel'),
      branchId: pipelineV2Digest,
      visitId: PipelineResourceId,
      stageId: PipelineResourceId,
      branchRevision: pipelineV2Revision.min(1),
      selected: z.boolean(),
      state: ParallelBranchView.shape.state,
      reason: ParallelBranchView.shape.reason,
      attemptId: PipelineResourceId.nullable(),
      invocationId: PipelineResourceId.nullable(),
      ownerInvocationId: PipelineResourceId.optional(),
      disposition: ParallelUnknownDisposition.shape.kind.nullable()
    })
  ])
)

export const PipelineEventSnapshot = lazyZodSchema(() =>
  z.strictObject({
    ...base,
    type: z.literal('snapshot'),
    watermark: PipelineEventCursor,
    projectId: pipelineV2Id,
    workspaceId: z.string().min(1).max(4096),
    run
  })
)

const eventFields = {
  ...base,
  cursor: PipelineEventCursor,
  change: lazyZodSchema(() => z.string().min(1).max(64)),
  link: PipelineEventFactLink.optional()
}
export const PipelineEventSourceFact = lazyZodSchema(() =>
  z.strictObject({
    ...eventFields,
    type: z.literal('source'),
    change: z.literal('source'),
    link: PipelineEventFactLink.extend({ origin: PipelineEventSourceOrigin }),
    source: PipelineEventSourcePayload,
    run
  })
)
export const PipelineEventFact = lazyZodSchema(() =>
  z.discriminatedUnion('type', [
    z.strictObject({
      ...eventFields,
      type: z.literal('event'),
      category: z.enum(['progress', 'blocked']),
      run: run.extend({ state: activeState })
    }),
    z.strictObject({
      ...eventFields,
      type: z.literal('terminal'),
      run: run.extend({ state: terminalState })
    }),
    PipelineEventSourceFact
  ])
)

const deliveredCursor = { ...base, deliveredCursor: PipelineEventCursor }
export const PipelineEventsLost = lazyZodSchema(() =>
  z.discriminatedUnion('recovery', [
    z.strictObject({
      ...deliveredCursor,
      type: z.literal('events_lost'),
      recovery: z.literal('reset'),
      reason: z.enum(['cursor_expired', 'generation_changed'])
    }),
    z.strictObject({
      ...deliveredCursor,
      type: z.literal('events_lost'),
      recovery: z.literal('replay'),
      reason: z.enum(['tail_deadline', 'slow_consumer'])
    })
  ])
)

export const PipelineEventError = lazyZodSchema(() =>
  z.strictObject({
    ...base,
    type: z.literal('error'),
    code: z.enum([
      'capability_unavailable',
      'invalid_argument',
      'permission_denied',
      'pipeline_not_found',
      'pipeline_workspace_instance_changed',
      'pipeline_runtime_identity_changed',
      'pipeline_stream_identity_unavailable',
      'pipeline_cursor_scope_mismatch',
      'pipeline_cursor_invalid',
      'pipeline_subscription_unavailable',
      'pipeline_stream_busy',
      'pipeline_stream_unavailable'
    ])
  })
)

export const PipelineEventSubscribed = lazyZodSchema(() =>
  z.strictObject({
    ...base,
    type: z.literal('subscribed'),
    subscriptionId: pipelineV2Id,
    acceptedCursor: PipelineEventCursor,
    watermark: PipelineEventCursor
  })
)

export const PipelineEventStreamFrame = lazyZodSchema(() =>
  z.union([
    PipelineEventSubscribed,
    PipelineEventFact,
    PipelineEventsLost,
    PipelineEventError,
    z.strictObject({ ...deliveredCursor, type: z.literal('heartbeat') })
  ])
)

export const PipelineEventSelector = lazyZodSchema(() =>
  z.strictObject({
    id: pipelineV2Id,
    projectId: pipelineV2Id,
    expectedInstanceId: pipelineV2Id,
    expectedRuntimeId: pipelineV2Id.optional()
  })
)
export const PipelineEventSubscribe = PipelineEventSelector.extend({ cursor: PipelineEventCursor })
export const PipelineEventPageRequest = PipelineEventSubscribe.extend({
  limit: lazyZodSchema(() => z.number().int().min(1).max(50).default(50))
})
export const PipelineEventPage = lazyZodSchema(() =>
  z.strictObject({
    ...base,
    type: z.literal('page'),
    watermark: PipelineEventCursor,
    events: z.array(PipelineEventFact).max(50)
  })
)

export const PipelineEventAck = lazyZodSchema(() =>
  z.strictObject({
    ...base,
    type: z.literal('ack'),
    subscriptionId: pipelineV2Id,
    appliedCursor: PipelineEventCursor
  })
)

export const PipelineEventCliFrame = lazyZodSchema(() =>
  z.union([
    PipelineEventSnapshot,
    PipelineEventStreamFrame,
    PipelineEventAck,
    z.strictObject({
      ...base,
      type: z.literal('transport_status'),
      status: z.literal('disconnected'),
      appliedCursor: PipelineEventCursor.optional()
    })
  ])
)

export type PipelineEventScope = z.infer<typeof PipelineEventScope>
export type PipelineEventCursor = z.infer<typeof PipelineEventCursor>
export type PipelineEventFact = z.infer<typeof PipelineEventFact>
export type PipelineEventSourceFact = z.infer<typeof PipelineEventSourceFact>
export type PipelineEventSourcePayload = z.infer<typeof PipelineEventSourcePayload>
export type PipelineEventSourceOrigin = z.infer<typeof PipelineEventSourceOrigin>
export type PipelineEventSnapshot = z.infer<typeof PipelineEventSnapshot>
export type PipelineEventSelector = z.infer<typeof PipelineEventSelector>
export type PipelineEventSubscribe = z.infer<typeof PipelineEventSubscribe>
export type PipelineEventStreamFrame = z.infer<typeof PipelineEventStreamFrame>
export type PipelineEventError = z.infer<typeof PipelineEventError>
export type PipelineEventCliFrame = z.infer<typeof PipelineEventCliFrame>
export type PipelineEventPage = z.infer<typeof PipelineEventPage>
export type PipelineEventsLost = z.infer<typeof PipelineEventsLost>
export type PipelineEventAck = z.infer<typeof PipelineEventAck>
