import { assertObjectSchema, resolveDataSchema } from './data-schema'
import {
  PARALLEL_WORKFLOW_PROFILE,
  GROUPED_WORKFLOW_PROFILE,
  WORKFLOW_COMMAND_PROFILE,
  WORKFLOW_COMPOSITION_PROFILE,
  workflowCommandStage
} from './workflow-command-profile'
import { validateWorkflowCompositionGraph } from './workflow-composition-graph'
import { isFreshOwnerGatedModel } from './workflow-mixed-profile'
import { isWorkflowParallelStage, workflowParallelMemberIds } from './workflow-parallel-validation'
import type { WorkflowCompilerProfile, WorkflowPlan, WorkflowStage } from './workflow-contract'

export const NATIVE_WORKFLOW_PROFILE: WorkflowCompilerProfile = {
  id: 'native-workflow@1',
  schemaVersion: 3,
  pins: {
    canonicalizer: 'canonical-json@1',
    schema: 'pipeline-plan@1',
    dataSchema: 'data-schema@1',
    bindings: 'data-bindings@1',
    router: 'pipeline-router@1',
    conditionEvaluator: null,
    capabilities: { 'model.pinnedChat': 1 }
  }
}

export const AUTOMATIC_WORKFLOW_PROFILE = 'auto'

export function automaticWorkflowProfile(plan: WorkflowPlan): WorkflowCompilerProfile {
  const groups = plan.stages.filter(isWorkflowParallelStage)
  if (groups.length) {
    const [group] = groups
    const children = new Set(workflowParallelMemberIds(group))
    const terminalCommands =
      groups.length === 1 &&
      group.id === plan.entryStageId &&
      plan.maxVisits === 1 &&
      group.edges.every(({ to, when }) => !when && 'end' in to) &&
      plan.stages.every(
        (stage) => stage === group || (children.has(stage.id) && workflowCommandStage(stage))
      )
    return terminalCommands ? PARALLEL_WORKFLOW_PROFILE : GROUPED_WORKFLOW_PROFILE
  }
  if (plan.stages.some(workflowCommandStage)) {
    return plan.stages.length === 1 ? WORKFLOW_COMMAND_PROFILE : WORKFLOW_COMPOSITION_PROFILE
  }
  return NATIVE_WORKFLOW_PROFILE
}

export function validateAutomaticWorkflowLimits(plan: WorkflowPlan) {
  for (const stage of plan.stages) {
    if (stage.kind === 'foreach') {
      const schema = assertObjectSchema(stage.inputSchema, plan.$defs).properties[stage.itemsInput]
      const items = schema && resolveDataSchema(schema, plan.$defs)
      if (items?.type !== 'array' || items.maxItems === undefined) {
        throw new Error(`pipeline_foreach_requires_item_limit ${stage.id}`)
      }
    }
  }
  const profile = automaticWorkflowProfile(plan)
  if (profile.id === WORKFLOW_COMMAND_PROFILE.id) {
    validateWorkflowCompositionGraph(plan, workflowCommandStage)
  }
  if (profile.id === NATIVE_WORKFLOW_PROFILE.id && !nativeWorkflowModelStage(plan)) {
    throw new Error(`pipeline_native_agent_shape ${plan.entryStageId}`)
  }
}

export function nativeWorkflowModelStage(
  plan: WorkflowPlan
): Extract<WorkflowStage, { kind: 'model' }> | undefined {
  const [stage] = plan.stages
  const edge = stage?.edges[0]
  if (
    stage?.kind === 'model' &&
    plan.stages.length === 1 &&
    plan.entryStageId === stage.id &&
    plan.maxVisits === 1 &&
    stage.maxVisits === 1 &&
    isFreshOwnerGatedModel(stage) &&
    stage.edges.length === 1 &&
    edge?.on === 'accepted' &&
    !edge.when &&
    'end' in edge.to &&
    edge.to.end === 'completed'
  ) {
    return stage
  }
  return undefined
}
