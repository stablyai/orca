import { lazyZodSchema } from '../schema/lazy-zod-schema'
import * as z from 'zod'
import { PipelineResourceId, PipelineTargetSelector } from '../pipelines/v3/pipeline-v3-target'

export const PipelineV3ResourcePreviewEnvelope = lazyZodSchema(() =>
  z.strictObject({
    codec: z.literal('canonical-json@1'),
    jsonText: z.string()
  })
)

export const PipelineV3ResourcePreviewParams = lazyZodSchema(() =>
  z
    .strictObject({
      projectId: PipelineResourceId,
      workspaceId: PipelineResourceId,
      expectedInstanceId: PipelineResourceId,
      expectedRuntimeId: PipelineResourceId.optional(),
      selector: PipelineTargetSelector,
      access: z.enum(['observe', 'write']),
      key: PipelineResourceId.optional()
    })
    .refine(
      (value) => (value.selector.namespace === 'fixture.report') === (value.key !== undefined)
    )
)
