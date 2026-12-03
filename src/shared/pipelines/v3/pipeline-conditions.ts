import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import * as z from 'zod'

export const PIPELINE_ROUTER = 'pipeline-router@1'
export const PIPELINE_CONDITION_EVALUATOR = 'typed-conditions@1'
export const PIPELINE_CONDITION_CAPABILITY = 'router.typedConditions'

const EdgeIdentity = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9_.:-]+$/)
)
const Scalar = lazyZodSchema(() => z.union([z.string(), z.number().int(), z.boolean(), z.null()]))

export const PipelineCondition = lazyZodSchema(() =>
  z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('present'), key: z.string() }),
    z.strictObject({ op: z.literal('eq'), key: z.string(), value: Scalar }),
    z.strictObject({ op: z.literal('ge'), key: z.string(), value: z.number().int() })
  ])
)
export type PipelineCondition = z.infer<typeof PipelineCondition>

export const PipelineEdgeTarget = lazyZodSchema(() =>
  z.union([
    z.strictObject({ stageId: EdgeIdentity }),
    z.strictObject({ end: z.enum(['completed', 'failed']) })
  ])
)
export const PipelineEdge = lazyZodSchema(() =>
  z.strictObject({
    id: EdgeIdentity,
    on: z.enum(['accepted', 'failed']),
    when: PipelineCondition.optional(),
    to: PipelineEdgeTarget
  })
)
export type PipelineEdge = z.infer<typeof PipelineEdge>

export type PipelineRoutingPins = {
  router: string
  conditionEvaluator: string | null
  capabilities: Readonly<Record<string, number>>
}

export type PipelineRoutingStage<Schema> = {
  id: string
  maxVisits: number
  outputSchema: Schema
  edges: readonly PipelineEdge[]
}

export type PipelineRoutingPlan<Schema> = {
  maxVisits: number
  stages: readonly PipelineRoutingStage<Schema>[]
}

export function supportsPipelineRouting(pins: PipelineRoutingPins): boolean {
  return (
    pins.router === PIPELINE_ROUTER &&
    (pins.conditionEvaluator === null ||
      (pins.conditionEvaluator === PIPELINE_CONDITION_EVALUATOR &&
        pins.capabilities[PIPELINE_CONDITION_CAPABILITY] === 1))
  )
}
