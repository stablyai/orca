import { assertDataValue, assertObjectSchema, resolveDataSchema } from './data-schema'
import type { WorkflowStage, WorkflowPlan } from './workflow-contract'
import { isWorkflowParallelStage, workflowParallelMemberIds } from './workflow-parallel-validation'

export function validateWorkflowCompositionGraph(
  plan: WorkflowPlan,
  isCommand: (stage: WorkflowStage) => boolean,
  grouped = false
) {
  const groups = grouped ? plan.stages.filter(isWorkflowParallelStage) : []
  const children = new Set(groups.flatMap(workflowParallelMemberIds))
  const stages = new Map(
    plan.stages.filter(({ id }) => !children.has(id)).map((stage) => [stage.id, stage])
  )
  for (const stage of plan.stages) {
    if (stage.maxVisits !== 1) {
      throw new Error(`pipeline_composition_stage_visit_limit ${stage.id}`)
    }
    const child = children.has(stage.id)
    if (child && stage.kind !== 'model' && stage.acceptance.ownerGate) {
      throw new Error(`pipeline_parallel_child_owner_gate ${stage.id}`)
    }
    if (grouped && isWorkflowParallelStage(stage)) {
      const output = assertObjectSchema(stage.outputSchema, plan.$defs)
      if ([...output.required].some((key) => key !== 'branches' && key !== 'status')) {
        throw new Error(`pipeline_parallel_output_schema_invalid ${stage.id}`)
      }
      if (Object.hasOwn(output.properties, 'status')) {
        try {
          assertDataValue('accepted', output.properties.status, plan.$defs)
        } catch {
          throw new Error(`pipeline_parallel_output_schema_invalid ${stage.id}`)
        }
      }
      if (stage.kind === 'foreach') {
        const schema = assertObjectSchema(stage.inputSchema, plan.$defs).properties[
          stage.itemsInput
        ]
        const items = schema && resolveDataSchema(schema, plan.$defs)
        if (items?.type !== 'array' || items.maxItems === undefined || items.maxItems > 32) {
          throw new Error(`pipeline_parallel_item_budget ${stage.id}`)
        }
      }
      if (stage.concurrency > 32 || (stage.kind === 'parallel' && stage.branches.length > 32)) {
        throw new Error(`pipeline_parallel_item_budget ${stage.id}`)
      }
      const invalid = stage.edges.find(
        ({ on, to, when }) =>
          when ||
          (on === 'failed'
            ? !('end' in to) || to.end !== 'failed'
            : 'end' in to && to.end !== 'completed')
      )
      if (invalid) {
        throw new Error(`pipeline_parallel_unsupported_edge ${invalid.id}`)
      }
      if (!stage.edges.some(({ on }) => on === 'accepted')) {
        throw new Error(`pipeline_composition_missing_fallback ${stage.id}`)
      }
    } else if (isCommand(stage)) {
      if (stage.acceptance.ownerGate) {
        throw new Error(`pipeline_composition_command_owner_gate ${stage.id}`)
      }
      if (!child && !stage.edges.some(({ on, when }) => on === 'accepted' && !when)) {
        throw new Error(`pipeline_composition_missing_fallback ${stage.id}`)
      }
      const failed = stage.edges.find(({ on, to }) => on === 'failed' && !('end' in to))
      if (failed) {
        throw new Error(`pipeline_composition_invalid_failure_edge ${failed.id}`)
      }
    } else if (stage.kind === 'model') {
      const [edge] = stage.edges
      if (
        stage.executor.session.kind !== 'fresh' ||
        stage.executor.agent.length > 64 ||
        (stage.executor.model.kind === 'explicit' && stage.executor.model.id.length > 128) ||
        (!child &&
          (stage.edges.length !== 1 ||
            edge?.on !== 'accepted' ||
            edge.when ||
            ('end' in edge.to && edge.to.end !== 'completed')))
      ) {
        throw new Error(`pipeline_composition_agent_route_or_executor ${stage.id}`)
      }
      validateWorkflowAgentResult(plan, stage)
    } else {
      throw new Error(`pipeline_composition_unsupported_stage ${stage.id}`)
    }
  }
  const lengths = new Map<string, number>()
  const visiting = new Set<string>()
  function longestRoute(id: string, edgeId?: string): number {
    const length = lengths.get(id)
    if (length !== undefined) {
      return length
    }
    const stage = stages.get(id)
    if (!stage || visiting.has(id)) {
      throw new Error(`pipeline_composition_requires_acyclic_routes ${edgeId ?? id}`)
    }
    visiting.add(id)
    const longest =
      1 +
      Math.max(
        0,
        ...stage.edges.flatMap((edge) =>
          'stageId' in edge.to ? [longestRoute(edge.to.stageId, edge.id)] : []
        )
      )
    visiting.delete(id)
    lengths.set(id, longest)
    return longest
  }
  if (longestRoute(plan.entryStageId) > plan.maxVisits) {
    throw new Error('pipeline_composition_visit_limit')
  }
  for (const id of stages.keys()) {
    if (!lengths.has(id)) {
      throw new Error(`pipeline_unreachable_stage ${id}`)
    }
  }
}

export function validateWorkflowAgentResult(
  plan: WorkflowPlan,
  stage: Extract<WorkflowStage, { kind: 'model' }>
) {
  if (
    stage.resultMode !== 'json' &&
    Object.keys(assertObjectSchema(stage.outputSchema, plan.$defs).properties).length > 0
  ) {
    throw new Error(`pipeline_agent_requires_json_result ${stage.id}`)
  }
}
