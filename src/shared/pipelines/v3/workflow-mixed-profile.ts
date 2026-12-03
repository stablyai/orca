import { encodePipelineJson } from './canonical-json'
import { assertObjectSchema } from './data-schema'
import {
  WorkflowContractUnsupported,
  type WorkflowCompilerProfile,
  type WorkflowEnvelope,
  type WorkflowStage
} from './workflow-contract'

export const WORKFLOW_MIXED_CAPABILITY = 'workflow.mixedLinear'
export const WORKFLOW_OPERATION_MARKER = 'workflow.operation@1'
export const WORKFLOW_MIXED_PROFILE: WorkflowCompilerProfile = {
  id: 'native-workflow-mixed@1',
  schemaVersion: 3,
  pins: {
    canonicalizer: 'canonical-json@1',
    schema: 'pipeline-plan@1',
    dataSchema: 'data-schema@1',
    bindings: 'data-bindings@1',
    router: 'pipeline-router@1',
    conditionEvaluator: null,
    capabilities: {
      [WORKFLOW_MIXED_CAPABILITY]: 1,
      'model.pinnedChat': 1,
      'operation.argv': 1,
      'resource.fencedWrite': 1
    }
  }
}

export const isWorkflowMixedRun = (id: string) => /^v3[xc]:[0-9a-f]{48}$/.test(id)

export function isWorkflowMixedProfile(pins: WorkflowEnvelope['body']['pins']) {
  return Object.hasOwn(pins.capabilities, WORKFLOW_MIXED_CAPABILITY)
}

export function isFreshOwnerGatedModel(stage: WorkflowStage) {
  return (
    stage.kind === 'model' &&
    stage.executor.session.kind === 'fresh' &&
    stage.executor.agent.length <= 64 &&
    (stage.executor.model.kind !== 'explicit' || stage.executor.model.id.length <= 128) &&
    stage.acceptance.ownerGate
  )
}

function hasLinearRoute(stage: WorkflowStage, next?: string) {
  const accepted = stage.edges.filter(({ on }) => on === 'accepted')
  const [edge] = accepted
  return (
    accepted.length === 1 &&
    stage.edges.every(({ when }) => !when) &&
    (next
      ? 'stageId' in edge.to && edge.to.stageId === next
      : 'end' in edge.to && edge.to.end === 'completed') &&
    stage.edges.every(
      ({ on, to }) =>
        on === 'accepted' || (stage.kind !== 'model' && 'end' in to && to.end === 'failed')
    )
  )
}

export function workflowMixedStages(
  { plan, pins: { operations, ...pins } }: WorkflowEnvelope['body'],
  at: WorkflowContractUnsupported['data']['at']
) {
  const unsupported = () => new WorkflowContractUnsupported(`${WORKFLOW_MIXED_CAPABILITY}@1`, at)
  const [model, operation] = plan.stages
  if (
    encodePipelineJson(pins) !== encodePipelineJson(WORKFLOW_MIXED_PROFILE.pins) ||
    model.kind !== 'model' ||
    !isFreshOwnerGatedModel(model) ||
    operation?.kind !== 'operation' ||
    plan.stages.length !== 2 ||
    plan.maxVisits !== plan.stages.length ||
    plan.entryStageId !== model.id ||
    plan.stages.some(
      (stage) => stage.maxVisits !== 1 || (stage.kind !== 'model' && stage.acceptance.ownerGate)
    ) ||
    !hasLinearRoute(model, operation.id) ||
    !hasLinearRoute(operation) ||
    operation.target.namespace !== 'fixture.report' ||
    operations[operation.id]?.id !== 'fixture.write-report' ||
    operations[operation.id].revision !== 1
  ) {
    throw unsupported()
  }
  const required = assertObjectSchema(operation.inputSchema, plan.$defs).required
  const isModelBinding = (binding: (typeof operation.inputs)[string]) =>
    binding.from === 'acceptedStage' &&
    binding.stageId === model.id &&
    binding.default === undefined
  if (
    Object.values(model.inputs).some(({ from }) => from !== 'runInput') ||
    !Object.entries(operation.inputs).some(
      ([key, binding]) => required.has(key) && isModelBinding(binding)
    ) ||
    Object.values(operation.inputs).some(
      (binding) => binding.from !== 'runInput' && !isModelBinding(binding)
    )
  ) {
    throw unsupported()
  }
  return { model, operation }
}
