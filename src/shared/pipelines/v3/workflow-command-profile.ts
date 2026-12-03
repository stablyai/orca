import { PIPELINE_PARALLEL_CAPABILITY } from './pipeline-parallel-contracts'
import { evaluatePipelineEdges } from './pipeline-condition-evaluator'
import {
  isWorkflowParallelStage,
  workflowParallelExtension,
  workflowParallelMemberIds
} from './workflow-parallel-validation'
import { validateWorkflowCompositionGraph } from './workflow-composition-graph'
import { digestPipelineJson, encodePipelineJson } from './canonical-json'
import { assertObjectSchema } from './data-schema'
import { WORKFLOW_COMMAND_OPERATION, validateCommandSchemas } from './workflow-command-definition'
import {
  WorkflowContractUnsupported,
  type WorkflowCommandReleases,
  type WorkflowDraft,
  type WorkflowEnvelope,
  type WorkflowOperationStage,
  type WorkflowPlan,
  type WorkflowProfilePins
} from './workflow-contract'

import {
  WORKFLOW_COMMAND_CAPABILITY,
  WORKFLOW_COMMAND_PROFILE,
  WORKFLOW_COMPOSITION_CAPABILITY,
  WORKFLOW_COMPOSITION_MAX_STAGES,
  WORKFLOW_COMPOSITION_PROFILE,
  GROUPED_WORKFLOW_PROFILE,
  isWorkflowGroupedProfile,
  PARALLEL_WORKFLOW_PROFILE,
  isWorkflowParallelCommandProfile,
  isWorkflowCompositionProfile,
  isWorkflowCommandProfile
} from './workflow-native-profile-pins'
export * from './workflow-native-profile-pins'

export function workflowCommandStage(
  stage: WorkflowPlan['stages'][number]
): stage is WorkflowOperationStage & { target: { namespace: 'workspace' } } {
  return stage.kind === 'operation' && stage.target.namespace === 'workspace'
}

function workflowCommandPin(
  key: WorkflowEnvelope['body']['key'],
  stageId: string,
  command: NonNullable<WorkflowEnvelope['body']['commands']>[string]
) {
  return {
    id: WORKFLOW_COMMAND_OPERATION,
    revision: key.version,
    digest: digestPipelineJson({ key, stageId, command })
  }
}

export function compileWorkflowCommandBody(
  draft: WorkflowDraft,
  key: WorkflowEnvelope['body']['key'],
  pins: WorkflowProfilePins,
  commands?: WorkflowCommandReleases
): WorkflowEnvelope['body'] | undefined {
  if (!isWorkflowCommandProfile(pins)) {
    if (commands || draft.commands) {
      throw new Error('pipeline_command_pin_invalid')
    }
    return undefined
  }
  const profile = isWorkflowGroupedProfile(pins)
    ? GROUPED_WORKFLOW_PROFILE
    : isWorkflowParallelCommandProfile(pins)
      ? PARALLEL_WORKFLOW_PROFILE
      : isWorkflowCompositionProfile(pins)
        ? WORKFLOW_COMPOSITION_PROFILE
        : WORKFLOW_COMMAND_PROFILE
  if (
    draft.compilerProfile !== profile.id ||
    Object.keys(draft.operations).length ||
    (!isWorkflowGroupedProfile(pins) && (!draft.commands || !commands)) ||
    Object.keys(draft.commands ?? {}).length !== Object.keys(commands ?? {}).length ||
    Object.entries(draft.commands ?? {}).some(([id, entry]) => {
      const resolved = commands && Object.hasOwn(commands, id) ? commands[id] : undefined
      return (
        !resolved ||
        (entry.kind === 'inline'
          ? resolved.reference !== undefined ||
            encodePipelineJson(entry.definition) !== encodePipelineJson(resolved.definition)
          : encodePipelineJson(resolved.reference ?? null) !== encodePipelineJson(entry))
      )
    })
  ) {
    throw new Error('pipeline_command_pin_invalid')
  }
  const operations = Object.fromEntries(
    Object.entries(commands ?? {}).map(([id, command]) => [
      id,
      workflowCommandPin(key, id, command)
    ])
  )
  const body = {
    key,
    plan: draft.plan,
    pins: { ...pins, operations },
    ...(commands && { commands })
  }
  workflowCommandEntries(body, 'preview')
  return body
}

export function workflowCommandStages(
  { key, plan, pins: { operations, ...pins }, commands }: WorkflowEnvelope['body'],
  at: WorkflowContractUnsupported['data']['at']
) {
  const unsupported = () => new WorkflowContractUnsupported(`${WORKFLOW_COMMAND_CAPABILITY}@1`, at)
  const [first, second] = plan.stages
  const model = first.kind === 'model' ? first : undefined
  const operation = model ? second : first
  if (
    encodePipelineJson(pins) !== encodePipelineJson(WORKFLOW_COMMAND_PROFILE.pins) ||
    !operation ||
    !workflowCommandStage(operation) ||
    plan.stages.length !== (model ? 2 : 1) ||
    plan.maxVisits !== plan.stages.length ||
    plan.entryStageId !== first.id ||
    operation.maxVisits !== 1 ||
    operation.acceptance.ownerGate ||
    !Object.hasOwn(commands ?? {}, operation.id) ||
    Object.keys(commands ?? {}).length !== 1 ||
    Object.keys(operations).length !== 1 ||
    !operation.edges.some(
      ({ on, to }) => on === 'accepted' && 'end' in to && to.end === 'completed'
    ) ||
    operation.edges.some(({ to }) => 'stageId' in to)
  ) {
    throw unsupported()
  }
  const command = commands![operation.id]
  if (
    encodePipelineJson(operations[operation.id] ?? null) !==
    encodePipelineJson(workflowCommandPin(key, operation.id, command))
  ) {
    throw unsupported()
  }
  if (model) {
    const [edge] = model.edges
    if (
      model.maxVisits !== 1 ||
      model.executor.session.kind !== 'fresh' ||
      model.executor.agent.length > 64 ||
      (model.executor.model.kind === 'explicit' && model.executor.model.id.length > 128) ||
      model.edges.length !== 1 ||
      edge?.on !== 'accepted' ||
      edge.when ||
      !('stageId' in edge.to) ||
      edge.to.stageId !== operation.id ||
      Object.values(model.inputs).some(({ from }) => from !== 'runInput') ||
      (model.resultMode !== 'json' &&
        (Object.keys(assertObjectSchema(model.outputSchema, plan.$defs).properties).length > 0 ||
          [...Object.values(operation.inputs), ...Object.values(plan.outputs)].some(
            (binding) => binding.from === 'acceptedStage' && binding.stageId === model.id
          )))
    ) {
      throw unsupported()
    }
  }
  validateCommandSchemas(plan, operation, command.definition)
  return { model, operation, command }
}

export function workflowCommandEntries(
  body: WorkflowEnvelope['body'],
  at: WorkflowContractUnsupported['data']['at']
) {
  if (isWorkflowParallelCommandProfile(body.pins)) {
    return workflowParallelCommandEntries(body, at).entries
  }
  if (!isWorkflowCompositionProfile(body.pins)) {
    const { operation, command } = workflowCommandStages(body, at)
    return [{ operation, command }]
  }
  const {
    key,
    plan,
    commands,
    pins: { operations, ...pins }
  } = body
  const unsupported = () =>
    new WorkflowContractUnsupported(`${WORKFLOW_COMPOSITION_CAPABILITY}@1`, at)
  const grouped = isWorkflowGroupedProfile(pins)
  const selected = grouped ? GROUPED_WORKFLOW_PROFILE : WORKFLOW_COMPOSITION_PROFILE
  const entries = plan.stages.filter(workflowCommandStage).map((operation) => ({
    operation,
    command: commands && Object.hasOwn(commands, operation.id) ? commands[operation.id] : undefined
  }))
  if (
    encodePipelineJson(pins) !== encodePipelineJson(selected.pins) ||
    plan.stages.length > WORKFLOW_COMPOSITION_MAX_STAGES ||
    (!grouped && entries.length === 0) ||
    entries.length !== Object.keys(commands ?? {}).length ||
    entries.length !== Object.keys(operations).length
  ) {
    throw unsupported()
  }
  validateWorkflowCompositionGraph(plan, workflowCommandStage, grouped)
  return entries.map(({ operation, command }) => {
    if (
      !command ||
      encodePipelineJson(operations[operation.id] ?? null) !==
        encodePipelineJson(workflowCommandPin(key, operation.id, command))
    ) {
      throw unsupported()
    }
    validateCommandSchemas(plan, operation, command.definition)
    return { operation, command }
  })
}

export function workflowParallelCommandEntries(
  { key, plan, pins: { operations, ...pins }, commands }: WorkflowEnvelope['body'],
  at: WorkflowContractUnsupported['data']['at']
) {
  const unsupported = () => new WorkflowContractUnsupported(PIPELINE_PARALLEL_CAPABILITY, at)
  const stage = plan.stages.find(({ id }) => id === plan.entryStageId)
  const group = plan.stages.find(isWorkflowParallelStage)
  if (group && group !== stage) {
    throw new Error(`pipeline_parallel_entry_required ${group.id}`)
  }
  if (
    !stage ||
    !isWorkflowParallelStage(stage) ||
    encodePipelineJson(pins) !== encodePipelineJson(PARALLEL_WORKFLOW_PROFILE.pins)
  ) {
    throw unsupported()
  }
  const extension = workflowParallelExtension(stage)
  const members = new Set(workflowParallelMemberIds(stage))
  for (const candidate of plan.stages) {
    if (members.has(candidate.id) && candidate.kind === 'model') {
      throw new Error(`pipeline_parallel_agent_unavailable ${candidate.id}`)
    }
    if (candidate !== stage && !members.has(candidate.id)) {
      throw new Error(`pipeline_parallel_stage_outside_join ${candidate.id}`)
    }
  }
  const invalidEdge = stage.edges.find(
    ({ on, to, when }) =>
      when || 'stageId' in to || to.end !== (on === 'accepted' ? 'completed' : 'failed')
  )
  if (invalidEdge) {
    throw new Error(`pipeline_parallel_unsupported_edge ${invalidEdge.id}`)
  }
  if (
    evaluatePipelineEdges(stage.edges, { state: 'accepted', output: {} }).result.kind !== 'edge'
  ) {
    throw new Error(`pipeline_composition_missing_fallback ${stage.id}`)
  }
  if (
    plan.maxVisits !== 1 ||
    stage.maxVisits !== 1 ||
    plan.stages.length !== members.size + 1 ||
    members.size !== Object.keys(commands ?? {}).length ||
    members.size !== Object.keys(operations).length
  ) {
    throw unsupported()
  }
  const entries = plan.stages
    .filter(({ id }) => members.has(id))
    .map((operation) => {
      const command = commands && Object.hasOwn(commands, operation.id) && commands[operation.id]
      if (
        !workflowCommandStage(operation) ||
        operation.acceptance.ownerGate ||
        !command ||
        encodePipelineJson(operations[operation.id] ?? null) !==
          encodePipelineJson(workflowCommandPin(key, operation.id, command))
      ) {
        throw unsupported()
      }
      validateCommandSchemas(plan, operation, command.definition)
      return { operation, command }
    })
  return { stage, extension, entries }
}
