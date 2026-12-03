import { lazyZodSchema } from '../schema/lazy-zod-schema'
import * as z from 'zod'
import { PipelineCheck, PipelineMutation, PipelineStage } from '../pipelines/pipeline-contracts'

const id = lazyZodSchema(() => z.string().min(1).max(256))
export const PipelineRunParams = lazyZodSchema(() => z.strictObject({ id }))
export const PipelineReconcileParams = lazyZodSchema(() =>
  z.strictObject({ id, setupTerminal: id.optional() })
)
export const PipelineContextParams = lazyZodSchema(() =>
  z.strictObject({
    id,
    artifactStage: PipelineStage.optional(),
    artifactIndex: z.number().int().min(0).max(127).optional()
  })
)
export const PipelineControlParams = lazyZodSchema(() =>
  z.strictObject({
    id,
    requestId: id,
    expectedRevision: z.number().int().min(0),
    expectedRuntimeId: id.optional()
  })
)
export const PipelineReceiptParams = lazyZodSchema(() =>
  PipelineControlParams.extend({
    kind: z.enum(['pause', 'resume', 'revalidate'])
  })
)
export const PipelineSubmitParams = lazyZodSchema(() =>
  z.strictObject({ id, mutation: PipelineMutation })
)
export const PipelineConfigureParams = lazyZodSchema(() =>
  z.strictObject({
    projectId: id,
    checks: z.array(PipelineCheck).min(1).max(16)
  })
)
