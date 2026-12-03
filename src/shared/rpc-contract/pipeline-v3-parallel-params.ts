import { lazyZodSchema } from '../schema/lazy-zod-schema'
import * as z from 'zod'
import {
  ParallelBranchSelector,
  ParallelScope,
  ParallelUnknownDisposition
} from '../pipelines/v3/pipeline-parallel-contracts'
import { PipelineResourceId } from '../pipelines/v3/pipeline-v3-target'

export const PIPELINE_PARALLEL_METHODS = {
  snapshot: 'pipeline.v3.parallel.snapshot',
  receipt: 'pipeline.v3.parallel.receipt',
  preserve: 'pipeline.v3.parallel.preserve'
} as const

export const ParallelRequestEnvelope = lazyZodSchema(() =>
  z.strictObject({
    codec: z.literal('canonical-json@1'),
    jsonText: z.string()
  })
)

const runtime = { expectedRuntimeId: PipelineResourceId.optional() }
export const ParallelSnapshotParams = lazyZodSchema(() =>
  z.strictObject({ ...runtime, scope: ParallelScope })
)
export const ParallelReceiptParams = lazyZodSchema(() =>
  z.strictObject({ ...runtime, attempt: ParallelBranchSelector })
)
export const ParallelPreserveParams = lazyZodSchema(() =>
  ParallelReceiptParams.extend({
    disposition: z.discriminatedUnion('kind', [
      ParallelUnknownDisposition,
      z.strictObject({ kind: z.literal('stop'), decisionId: PipelineResourceId }),
      z.strictObject({ kind: z.literal('retry'), decisionId: PipelineResourceId }),
      z.strictObject({ kind: z.literal('accept'), decisionId: PipelineResourceId })
    ]),
    expectedRevision: z.number().int().positive(),
    expectedRunRevision: z.number().int().positive()
  })
)
export type ParallelPreserveParams = z.infer<typeof ParallelPreserveParams>
