import {
  PIPELINE_CONDITION_EVALUATOR,
  supportsPipelineRouting,
  type PipelineEdge,
  type PipelineRoutingPins,
  type PipelineRoutingPlan
} from './pipeline-conditions'

type ScalarKind = 'integer' | 'string' | 'boolean' | 'null'

export type PipelineConditionSchemas<Schema> = {
  properties(schema: Schema): Readonly<Record<string, Schema>>
  isAssignable(schema: Schema, target: { type: ScalarKind | ScalarKind[] }): boolean
}

function validateOperand<Schema>(
  { id, when }: PipelineEdge,
  properties: Readonly<Record<string, Schema>>,
  schemas: PipelineConditionSchemas<Schema>
): void {
  if (when === undefined) {
    return
  }
  if (!Object.hasOwn(properties, when.key)) {
    throw new Error(`pipeline_condition_key_unknown ${id}`)
  }
  const operand = properties[when.key]
  if (
    when.op === 'eq' &&
    !schemas.isAssignable(operand, { type: ['string', 'integer', 'boolean', 'null'] })
  ) {
    throw new Error(`pipeline_condition_operand_not_scalar ${id}`)
  }
  if (when.op === 'ge' && !schemas.isAssignable(operand, { type: 'integer' })) {
    const code = schemas.isAssignable(operand, { type: ['integer', 'null'] })
      ? 'nullable_ge_operand'
      : 'pipeline_condition_operand_not_integer'
    throw new Error(`${code} ${id}`)
  }
}

export function validatePipelineRouting<Schema>(
  plan: PipelineRoutingPlan<Schema>,
  pins: PipelineRoutingPins,
  schemas: PipelineConditionSchemas<Schema>
): void {
  if (!supportsPipelineRouting(pins)) {
    throw new Error('pipeline_contract_unsupported evaluator')
  }
  const stages = new Set(plan.stages.map(({ id }) => id))
  const edgeIds = new Set<string>()
  for (const stage of plan.stages) {
    const unconditional = new Set<PipelineEdge['on']>()
    for (const edge of stage.edges) {
      const { id, on, to, when } = edge
      if (
        edgeIds.has(id) ||
        unconditional.has(on) ||
        ('stageId' in to ? !stages.has(to.stageId) : on === 'failed' && to.end === 'completed')
      ) {
        throw new Error(`pipeline_edge_invalid ${id}`)
      }
      edgeIds.add(id)
      if (when === undefined) {
        unconditional.add(on)
        continue
      }
      if (on === 'failed') {
        throw new Error(`pipeline_failure_condition_forbidden ${id}`)
      }
      if (pins.conditionEvaluator !== PIPELINE_CONDITION_EVALUATOR) {
        throw new Error('pipeline_contract_unsupported evaluator')
      }
      validateOperand(edge, schemas.properties(stage.outputSchema), schemas)
    }
  }
}
