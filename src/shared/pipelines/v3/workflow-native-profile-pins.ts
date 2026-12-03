import { PIPELINE_CONDITION_CAPABILITY, PIPELINE_CONDITION_EVALUATOR } from './pipeline-conditions'
import type { WorkflowCompilerProfile, WorkflowProfilePins } from './workflow-contract'

export const WORKFLOW_COMMAND_CAPABILITY = 'operation.workspaceCommand'
export const WORKFLOW_COMMAND_PROFILE: WorkflowCompilerProfile = {
  id: 'native-workflow-command@1',
  schemaVersion: 3,
  pins: {
    canonicalizer: 'canonical-json@1',
    schema: 'pipeline-plan@1',
    dataSchema: 'data-schema@1',
    bindings: 'data-bindings@1',
    router: 'pipeline-router@1',
    conditionEvaluator: PIPELINE_CONDITION_EVALUATOR,
    capabilities: {
      [WORKFLOW_COMMAND_CAPABILITY]: 1,
      [PIPELINE_CONDITION_CAPABILITY]: 1,
      'model.pinnedChat': 1
    }
  }
}

export const WORKFLOW_COMPOSITION_CAPABILITY = 'workflow.workspaceComposition'
export const WORKFLOW_COMPOSITION_MAX_STAGES = 32
export const WORKFLOW_COMPOSITION_PROFILE: WorkflowCompilerProfile = {
  ...WORKFLOW_COMMAND_PROFILE,
  id: 'native-workflow-composition@1',
  pins: {
    ...WORKFLOW_COMMAND_PROFILE.pins,
    capabilities: {
      ...WORKFLOW_COMMAND_PROFILE.pins.capabilities,
      [WORKFLOW_COMPOSITION_CAPABILITY]: 1
    }
  }
}

export const GROUPED_WORKFLOW_CAPABILITY = 'workflow.groupedComposition'
export const GROUPED_WORKFLOW_PROFILE: WorkflowCompilerProfile = {
  ...WORKFLOW_COMPOSITION_PROFILE,
  id: 'native-workflow-grouped-composition@1',
  pins: {
    ...WORKFLOW_COMPOSITION_PROFILE.pins,
    capabilities: {
      ...WORKFLOW_COMPOSITION_PROFILE.pins.capabilities,
      'workflow.parallel': 1,
      [GROUPED_WORKFLOW_CAPABILITY]: 1
    }
  }
}

export const isWorkflowGroupedProfile = (pins: Pick<WorkflowProfilePins, 'capabilities'>) =>
  pins.capabilities[GROUPED_WORKFLOW_CAPABILITY] === 1

export const PARALLEL_WORKFLOW_PROFILE: WorkflowCompilerProfile = {
  ...WORKFLOW_COMMAND_PROFILE,
  id: 'native-workflow-parallel-command@1',
  pins: {
    ...WORKFLOW_COMMAND_PROFILE.pins,
    conditionEvaluator: null,
    capabilities: { [WORKFLOW_COMMAND_CAPABILITY]: 1, 'workflow.parallel': 1 }
  }
}

export const isWorkflowParallelCommandProfile = (pins: Pick<WorkflowProfilePins, 'capabilities'>) =>
  isWorkflowCommandProfile(pins) &&
  pins.capabilities['workflow.parallel'] === 1 &&
  !isWorkflowGroupedProfile(pins)

export const isWorkflowCompositionProfile = (pins: Pick<WorkflowProfilePins, 'capabilities'>) =>
  Object.hasOwn(pins.capabilities, WORKFLOW_COMPOSITION_CAPABILITY)

export const isWorkflowCompositionRun = (id: string) => /^v3g:[0-9a-f]{48}$/.test(id)

export const isWorkflowCommandProfile = (pins: Pick<WorkflowProfilePins, 'capabilities'>) =>
  Object.hasOwn(pins.capabilities, WORKFLOW_COMMAND_CAPABILITY)
