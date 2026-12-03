import * as z from 'zod'
import { PipelineResourceId } from './pipeline-v3-target'
import { PipelineV2ResponseObservation } from '../v2/pipeline-v2-response-observation'
import { OperationDigest } from './pipeline-operation-manifest'

export const PIPELINE_PARALLEL_CAPABILITY = 'workflow.parallel@1'

export const ParallelBranchKey = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/)
export const ParallelSourceCommit = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
export const ParallelWorkspaceRequest = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('current') }),
  z.strictObject({ kind: z.literal('isolated') })
])
export type ParallelWorkspaceRequest = z.infer<typeof ParallelWorkspaceRequest>

const member = z.strictObject({
  stageId: PipelineResourceId,
  workspace: ParallelWorkspaceRequest
})
const policy = {
  concurrency: z.number().int().positive(),
  join: z.strictObject({
    acceptance: z.literal('all-complete'),
    onFailure: z.enum(['fail', 'hold']),
    empty: z.enum(['accept', 'hold'])
  })
}

// GL-3 supplies the surrounding stage fields, bindings and child stage validation.
export const ParallelStageExtension = z
  .discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('parallel'),
      branches: z
        .array(member.extend({ key: ParallelBranchKey, inputKey: PipelineResourceId }))
        .min(1),
      ...policy
    }),
    z.strictObject({
      kind: z.literal('foreach'),
      itemsInput: PipelineResourceId,
      itemKey: PipelineResourceId,
      body: member,
      ...policy
    })
  ])
  .refine(
    (stage) =>
      stage.kind === 'foreach' ||
      new Set(stage.branches.map(({ key }) => key)).size === stage.branches.length,
    'pipeline_parallel_duplicate_key'
  )
export type ParallelStageExtension = z.infer<typeof ParallelStageExtension>

export const ParallelScope = z.strictObject({
  runId: PipelineResourceId,
  stageId: PipelineResourceId,
  visitId: PipelineResourceId,
  projectId: PipelineResourceId,
  hostId: PipelineResourceId,
  workspaceId: z.string().min(1).max(4096),
  workspaceInstanceId: PipelineResourceId
})
export type ParallelScope = z.infer<typeof ParallelScope>

const input = z.record(z.string(), z.json())
const dependencies = z.record(PipelineResourceId, OperationDigest)
export const ParallelBranchPin = member.extend({
  key: ParallelBranchKey,
  input,
  inputDigest: OperationDigest,
  dependencyDigests: dependencies,
  stageDigest: OperationDigest,
  sourceCommit: ParallelSourceCommit.nullable(),
  digest: OperationDigest
})
export type ParallelBranchPin = z.infer<typeof ParallelBranchPin>

export const ParallelEvidence = z.strictObject({
  receiptId: PipelineResourceId,
  digest: OperationDigest
})
const usage = z.record(PipelineResourceId, z.number().int().nonnegative()).nullable()
const evidence = z.array(ParallelEvidence)
const blockedReason = z.enum([
  'resource_conflict',
  'target_changed',
  'unsupported',
  'authority_unavailable',
  'execution_blocked'
])
export const ParallelBranchResult = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('complete'),
    output: input,
    evidence: evidence.min(1),
    usage
  }),
  z.strictObject({ state: z.literal('failed'), evidence: evidence.min(1), usage }),
  z.strictObject({ state: z.literal('blocked'), reason: blockedReason, evidence, usage }),
  z.strictObject({ state: z.literal('unknown'), evidence, usage })
])
export type ParallelBranchResult = z.infer<typeof ParallelBranchResult>

export const ParallelBranchSelector = z.strictObject({
  scope: ParallelScope,
  key: ParallelBranchKey,
  invocationId: PipelineResourceId,
  attemptId: PipelineResourceId,
  pinDigest: OperationDigest
})
export type ParallelBranchSelector = z.infer<typeof ParallelBranchSelector>

export const ParallelUnknownDisposition = z.strictObject({
  kind: z.literal('preserve'),
  decisionId: PipelineResourceId
})
export type ParallelUnknownDisposition = z.infer<typeof ParallelUnknownDisposition>

const workspaceIdentity = z.strictObject({
  id: z.string().min(1).max(4096),
  instanceId: PipelineResourceId,
  hostId: PipelineResourceId,
  projectId: PipelineResourceId
})
export const ParallelWorkspaceBinding = z.discriminatedUnion('ownership', [
  workspaceIdentity.extend({ ownership: z.literal('borrowed') }),
  workspaceIdentity.extend({
    ownership: z.literal('owned'),
    creationId: PipelineResourceId,
    sourceCommit: ParallelSourceCommit
  })
])
export type ParallelWorkspaceBinding = z.infer<typeof ParallelWorkspaceBinding>

export const ParallelBranchView = z.strictObject({
  key: ParallelBranchKey,
  selected: z.boolean(),
  stageId: PipelineResourceId,
  desiredPinDigest: OperationDigest.nullable(),
  state: z.enum(['missing', 'complete', 'failed', 'blocked', 'unknown']),
  reason: blockedReason.nullable(),
  attempt: ParallelBranchSelector.nullable(),
  ownerInvocationId: PipelineResourceId.optional(),
  kind: z.literal('agent').optional(),
  attemptNumber: z.number().int().min(1).max(3).optional(),
  agent: z
    .strictObject({
      dispatchId: PipelineResourceId,
      sessionId: PipelineResourceId,
      awaitingApproval: z.boolean().optional(),
      observation: PipelineV2ResponseObservation.optional()
    })
    .optional(),
  workspace: ParallelWorkspaceBinding.nullable(),
  evidence,
  usage,
  disposition: ParallelUnknownDisposition.nullable()
})
export type ParallelBranchView = z.infer<typeof ParallelBranchView>

export const ParallelView = z.strictObject({
  scope: ParallelScope,
  ownerInvocationId: PipelineResourceId.optional(),
  revision: z.number().int().positive(),
  join: z.enum(['accepted', 'failed', 'held', 'pending']),
  branches: z.array(ParallelBranchView)
})
export type ParallelView = z.infer<typeof ParallelView>
