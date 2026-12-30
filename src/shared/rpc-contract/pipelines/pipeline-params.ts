import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { pipelineId } from '../../pipelines/pipeline-schema'

export const PipelineList = lazyZodSchema(() =>
  z.strictObject({ repo: z.string().min(1).optional() })
)
export const PipelineShow = lazyZodSchema(() =>
  z.strictObject({ repo: z.string().min(1).optional(), id: pipelineId })
)
export const PipelineValidate = lazyZodSchema(() => z.strictObject({ content: z.string() }))

export const PipelineRun = lazyZodSchema(() =>
  z.strictObject({
    id: pipelineId,
    repo: z.string().min(1).optional(),
    worktree: z.string().min(1),
    inputs: z.record(pipelineId, z.string().max(16_384)).optional(),
    startAt: pipelineId.optional(),
    dryRun: z.boolean().optional()
  })
)
export const PipelineRunId = lazyZodSchema(() => z.strictObject({ run: z.string().min(1) }))
export const PipelineGateRemind = lazyZodSchema(() => z.strictObject({ run: z.string().min(1) }))
export const PipelineGateDecision = lazyZodSchema(() =>
  z.strictObject({
    run: z.string().min(1),
    stage: pipelineId,
    approve: z.boolean(),
    note: z.string().max(4_096).optional()
  })
)
export const PipelineApprove = lazyZodSchema(() =>
  z.strictObject({
    repo: z.string().min(1),
    id: pipelineId,
    hash: z.string().regex(/^[a-f0-9]{64}$/),
    fullAccess: z.boolean()
  })
)
