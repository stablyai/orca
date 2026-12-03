import {
  assertObjectSchema,
  dataSchemaAssignable,
  resolveDataSchema,
  type DataSchema
} from './data-schema'
import { ParallelStageExtension } from './pipeline-parallel-contracts'
import type { WorkflowParallelStage, WorkflowPlan, WorkflowStage } from './workflow-contract'

export function isWorkflowParallelStage(stage: WorkflowStage): stage is WorkflowParallelStage {
  return stage.kind === 'parallel' || stage.kind === 'foreach'
}

export function workflowParallelExtension(stage: WorkflowParallelStage): ParallelStageExtension {
  const { kind, concurrency, join } = stage
  return ParallelStageExtension.parse(
    kind === 'parallel'
      ? { kind, concurrency, join, branches: stage.branches }
      : {
          kind,
          concurrency,
          join,
          itemsInput: stage.itemsInput,
          itemKey: stage.itemKey,
          body: stage.body
        }
  )
}

export function workflowParallelMemberIds(stage: WorkflowParallelStage): string[] {
  return stage.kind === 'foreach'
    ? [stage.body.stageId]
    : stage.branches.map(({ stageId }) => stageId)
}

export function validateWorkflowParallelPlan(
  plan: WorkflowPlan,
  byId: ReadonlyMap<string, WorkflowStage>
) {
  const children = new Map<string, string>()
  const groups = plan.stages.filter(isWorkflowParallelStage)
  if (!groups.length) {
    return children
  }
  const definitions = plan.$defs
  for (const group of groups) {
    const extension = workflowParallelExtension(group)
    const { properties, required } = assertObjectSchema(group.inputSchema, definitions)
    const members =
      extension.kind === 'foreach'
        ? [{ ...extension.body, inputKey: extension.itemsInput }]
        : extension.branches
    const branchArray = assertObjectSchema(group.outputSchema, definitions)
    const results =
      branchArray.properties.branches &&
      resolveDataSchema(branchArray.properties.branches, definitions)
    if (!branchArray.required.has('branches') || results?.type !== 'array' || !results.items) {
      throw new Error(`pipeline_parallel_output_schema_invalid ${group.id}`)
    }
    for (const member of members) {
      const child = byId.get(member.stageId)
      const owner = children.get(member.stageId)
      if (
        !child ||
        isWorkflowParallelStage(child) ||
        (owner && owner !== group.id) ||
        child.edges.length ||
        child.maxVisits !== 1 ||
        Object.keys(child.inputs).length
      ) {
        throw new Error(`pipeline_parallel_child_invalid ${child?.id ?? group.id}`)
      }
      if (!required.has(member.inputKey) || !Object.hasOwn(properties, member.inputKey)) {
        throw new Error(`pipeline_parallel_input_schema_invalid ${group.id}`)
      }
      const input = resolveDataSchema(properties[member.inputKey], definitions)
      const item =
        extension.kind === 'foreach' ? (input.type === 'array' ? input.items : undefined) : input
      if (!item || !dataSchemaAssignable(item, child.inputSchema, definitions)) {
        throw new Error(`pipeline_parallel_input_schema_invalid ${group.id}`)
      }
      if (extension.kind === 'foreach') {
        const itemSchema = assertObjectSchema(item, definitions)
        if (
          !itemSchema.required.has(extension.itemKey) ||
          !Object.hasOwn(itemSchema.properties, extension.itemKey) ||
          !dataSchemaAssignable(
            itemSchema.properties[extension.itemKey],
            { type: 'string' },
            definitions
          )
        ) {
          throw new Error(`pipeline_parallel_item_key_invalid ${group.id}`)
        }
      }
      const result: DataSchema = {
        type: 'object',
        additionalProperties: false,
        required: ['key', 'output'],
        properties: {
          key: { type: 'string', minLength: 1, maxLength: 128 },
          output: child.outputSchema
        }
      }
      if (!dataSchemaAssignable(result, results.items, definitions)) {
        throw new Error(`pipeline_parallel_output_schema_invalid ${group.id}`)
      }
      children.set(child.id, group.id)
    }
  }
  if (
    children.has(plan.entryStageId) ||
    plan.stages.some(({ edges }) =>
      edges.some(({ to }) => 'stageId' in to && children.has(to.stageId))
    ) ||
    [plan.outputs, ...plan.stages.map(({ inputs }) => inputs)].some((bindings) =>
      Object.values(bindings).some(
        (binding) => binding.from === 'acceptedStage' && children.has(binding.stageId)
      )
    )
  ) {
    throw new Error('pipeline_parallel_child_scope_invalid')
  }
  return children
}
