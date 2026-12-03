import { pipelineJsonObject, type PipelineJson, type PipelineJsonObject } from './canonical-json'
import {
  assertDataValue,
  assertObjectSchema,
  dataSchemaAssignable,
  type DataSchema
} from './data-schema'
import type { WorkflowBinding, WorkflowPlan } from './workflow-contract'

function bypassesProducer(plan: WorkflowPlan, consumer: string | undefined, producer: string) {
  const stages = new Map(plan.stages.map((stage) => [stage.id, stage]))
  const visited = new Set<string>()
  const pending = [plan.entryStageId]
  while (pending.length) {
    const id = pending.pop()!
    if (id === consumer) {
      return true
    }
    if (visited.has(id)) {
      continue
    }
    visited.add(id)
    for (const { on, to } of stages.get(id)!.edges) {
      if (id === producer && on === 'accepted') {
        continue
      }
      if ('stageId' in to) {
        pending.push(to.stageId)
      } else if (consumer === undefined && to.end === 'completed') {
        return true
      }
    }
  }
  return false
}

export function validateWorkflowBindings(
  plan: WorkflowPlan,
  bindings: Record<string, WorkflowBinding>,
  target: DataSchema,
  consumer?: string
) {
  const definitions = plan.$defs
  const destination = assertObjectSchema(target, definitions)
  for (const key of destination.required) {
    if (!Object.hasOwn(bindings, key)) {
      throw new Error(`pipeline_binding_required ${key}`)
    }
  }
  for (const [key, binding] of Object.entries(bindings)) {
    const stage =
      binding.from === 'acceptedStage' && plan.stages.find(({ id }) => id === binding.stageId)
    const source = binding.from === 'runInput' ? plan.inputSchema : stage && stage.outputSchema
    if (!source || !Object.hasOwn(destination.properties, key)) {
      throw new Error(`pipeline_binding_invalid ${key}`)
    }
    const from = assertObjectSchema(source, definitions)
    const property = destination.properties[key]
    if (
      !Object.hasOwn(from.properties, binding.key) ||
      !dataSchemaAssignable(from.properties[binding.key], property, definitions)
    ) {
      throw new Error(`pipeline_binding_type_mismatch ${key}`)
    }
    if (binding.default !== undefined) {
      assertDataValue(binding.default, property, definitions, key)
    } else if (
      destination.required.has(key) &&
      (!from.required.has(binding.key) || (stage && bypassesProducer(plan, consumer, stage.id)))
    ) {
      throw new Error(`pipeline_binding_missing_on_route ${key}`)
    }
  }
}

export type WorkflowAcceptedVisit = {
  stageId: string
  visitId: string
  invocationId: string
  candidateId: string
  outputDigest: string
  output: PipelineJsonObject
}

export function bindWorkflowValues(
  plan: WorkflowPlan,
  bindings: Record<string, WorkflowBinding>,
  schema: DataSchema,
  runInput: PipelineJsonObject,
  causalPredecessors: readonly WorkflowAcceptedVisit[] = []
) {
  const entries: [string, PipelineJson][] = []
  const evidence = Object.entries(bindings).map(([key, binding]) => {
    const visit =
      binding.from === 'acceptedStage'
        ? causalPredecessors.find((item) => item.stageId === binding.stageId)
        : undefined
    const source = binding.from === 'runInput' ? runInput : visit?.output
    const present = Boolean(source && Object.hasOwn(source, binding.key))
    const value = present ? source![binding.key] : binding.default
    if (value !== undefined) {
      entries.push([key, value])
    }
    return {
      key,
      origin: present ? 'source' : value === undefined ? 'missing' : 'default',
      ...(visit
        ? {
            visitId: visit.visitId,
            invocationId: visit.invocationId,
            candidateId: visit.candidateId,
            outputDigest: visit.outputDigest
          }
        : {})
    }
  })
  const values = Object.fromEntries(entries)
  assertDataValue(values, schema, plan.$defs)
  return { values, evidence }
}

export function assertWorkflowInput(plan: WorkflowPlan, input: PipelineJson): PipelineJsonObject {
  assertDataValue(input, plan.inputSchema, plan.$defs)
  if (!pipelineJsonObject(input)) {
    throw new Error('pipeline_input_object_required')
  }
  return input
}
