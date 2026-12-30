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
