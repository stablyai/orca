import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import * as z from 'zod'
import { PipelineResourceId, TargetIdentity, TargetPin } from './pipeline-v3-target'

export const ResourceAttempt = lazyZodSchema(() =>
  z.strictObject({
    runId: PipelineResourceId,
    visitId: PipelineResourceId,
    invocationId: PipelineResourceId,
    effectId: PipelineResourceId,
    attemptId: PipelineResourceId
  })
)
export type ResourceAttempt = z.infer<typeof ResourceAttempt>

export const ResourceClaim = lazyZodSchema(() =>
  z.strictObject({
    owner: ResourceAttempt,
    target: TargetPin,
    fence: z.number().int().positive()
  })
)
export type ResourceClaim = z.infer<typeof ResourceClaim>

export const ResourceEffectOutcome = lazyZodSchema(() =>
  z.discriminatedUnion('state', [
    z.strictObject({ state: z.literal('unknown') }),
    z.strictObject({ state: z.literal('not_applied'), receiptId: PipelineResourceId }),
    z.strictObject({
      state: z.literal('applied'),
      receiptId: PipelineResourceId,
      observed: TargetIdentity.optional()
    })
  ])
)
export type ResourceEffectOutcome = z.infer<typeof ResourceEffectOutcome>

export type ResourceRefusal = {
  code: 'resource_conflict' | 'resource_claim_stale' | 'target_changed' | 'effect_unknown'
}

export type ResourceUnsupported = {
  code: 'pipeline_contract_unsupported'
  at: 'preview' | 'acquire' | 'verify'
  kind: 'target'
  required: TargetPin['namespace']
}

export type ResourceAcquireResult =
  | { code: 'acquired'; claim: ResourceClaim }
  | ResourceRefusal
  | ResourceUnsupported

export type ResourceVerifyResult = { code: 'verified' } | ResourceRefusal | ResourceUnsupported
export type ResourceReleaseResult = { code: 'released' } | ResourceRefusal

export type ResourceClaimPort = {
  acquire(owner: ResourceAttempt, target: TargetPin): Promise<ResourceAcquireResult>
  verify(claim: ResourceClaim): Promise<ResourceVerifyResult>
  release(claim: ResourceClaim, outcome: ResourceEffectOutcome): Promise<ResourceReleaseResult>
}
