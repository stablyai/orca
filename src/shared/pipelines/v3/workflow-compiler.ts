import type { ZodType } from 'zod'
import {
  decodePipelineJson,
  digestPipelineJson,
  encodePipelineJson,
  pipelineJsonObject
} from './canonical-json'
import { assertObjectSchema, createDataSchemaValidator, dataSchemaAssignable } from './data-schema'
import { validatePipelineRouting } from './pipeline-condition-validation'
import { validateWorkflowBindings } from './workflow-bindings'
import { validateWorkflowAgentResult } from './workflow-composition-graph'
import {
  PARALLEL_WORKFLOW_PROFILE,
  GROUPED_WORKFLOW_PROFILE,
  WORKFLOW_COMMAND_PROFILE,
  WORKFLOW_COMPOSITION_PROFILE,
  compileWorkflowCommandBody,
  workflowCommandStage,
  WORKFLOW_COMMAND_CAPABILITY
} from './workflow-command-profile'
import {
  WORKFLOW_MIXED_PROFILE,
  isWorkflowMixedProfile,
  workflowMixedStages
} from './workflow-mixed-profile'
import { PIPELINE_PARALLEL_CAPABILITY } from './pipeline-parallel-contracts'
import {
  isWorkflowParallelStage,
  validateWorkflowParallelPlan,
  workflowParallelMemberIds
} from './workflow-parallel-validation'
import {
  WorkflowDraft,
  WorkflowDraftDocument,
  WorkflowContractUnsupported,
  WorkflowEnvelope,
  WorkflowProfilePins,
  WorkflowRegistrySnapshotBody,
  WorkflowReleaseKey,
  type WorkflowCompileExtensions,
  type WorkflowCompilerProfile,
  type WorkflowCommandReleases,
  type WorkflowPlan,
  type WorkflowRegistrySnapshot
} from './workflow-contract'

import {
  AUTOMATIC_WORKFLOW_PROFILE,
  automaticWorkflowProfile,
  NATIVE_WORKFLOW_PROFILE,
  validateAutomaticWorkflowLimits
} from './workflow-native-profile'

export { NATIVE_WORKFLOW_PROFILE } from './workflow-native-profile'

export function workflowCompilerProfile(id: string): WorkflowCompilerProfile {
  if (id === GROUPED_WORKFLOW_PROFILE.id) {
    return GROUPED_WORKFLOW_PROFILE
  }
  if (id === WORKFLOW_COMPOSITION_PROFILE.id) {
    return WORKFLOW_COMPOSITION_PROFILE
  }
  if (id === WORKFLOW_COMMAND_PROFILE.id) {
    return WORKFLOW_COMMAND_PROFILE
  }
  if (id === WORKFLOW_MIXED_PROFILE.id) {
    return WORKFLOW_MIXED_PROFILE
  }
  if (id === PARALLEL_WORKFLOW_PROFILE.id) {
    return PARALLEL_WORKFLOW_PROFILE
  }
  return NATIVE_WORKFLOW_PROFILE
}
export const EMPTY_WORKFLOW_REGISTRY: WorkflowRegistrySnapshot = {
  body: { manifests: [] },
  digest: digestPipelineJson({ manifests: [] })
}

function parseClosed<T>(schema: ZodType<T>, input: unknown): T {
  const bytes = encodePipelineJson(input)
  const parsed = schema.parse(input)
  if (encodePipelineJson(parsed) !== bytes) {
    throw new Error('pipeline_schema_changes_value')
  }
  return parsed
}

export function workflowUsesRetiredChecks(value: unknown): boolean {
  if (!pipelineJsonObject(value)) {
    return false
  }
  const stages = pipelineJsonObject(value.plan) ? value.plan.stages : value.stages
  return (
    value.compilerProfile === 'native-workflow-agent-check@1' ||
    value.compilerProfile === 'native-workflow-parallel@1' ||
    (Array.isArray(stages) &&
      stages.some((stage) => pipelineJsonObject(stage) && stage.kind === 'checks'))
  )
}

function assertCurrentWorkflowDocument(value: unknown) {
  if (workflowUsesRetiredChecks(value)) {
    throw new Error('pipeline_check_stage_retired')
  }
}

export function decodeWorkflowDraft(text: string | Uint8Array): WorkflowDraft {
  const raw = decodePipelineJson(text)
  assertCurrentWorkflowDocument(raw)
  return parseClosed(WorkflowDraft, raw)
}

export function decodeWorkflowDraftDocument(text: string | Uint8Array): WorkflowDraftDocument {
  const raw = decodePipelineJson(text)
  assertCurrentWorkflowDocument(raw)
  return parseClosed(WorkflowDraftDocument, raw)
}

export function decodeWorkflowDraftForCompilation(text: string): WorkflowDraft {
  const draft = decodeWorkflowDraft(text)
  if (draft.compilerProfile === AUTOMATIC_WORKFLOW_PROFILE) {
    validateAutomaticWorkflowLimits(draft.plan)
    return { ...draft, compilerProfile: automaticWorkflowProfile(draft.plan).id }
  }
  return draft
}

function validatePlan(plan: WorkflowPlan, pins: WorkflowProfilePins) {
  const validateSchema = createDataSchemaValidator(plan.$defs)
  for (const schema of [
    ...Object.values(plan.$defs),
    plan.inputSchema,
    plan.outputSchema,
    ...plan.stages.flatMap((stage) => [stage.inputSchema, stage.outputSchema])
  ]) {
    validateSchema(schema)
  }
  const byId = new Map(plan.stages.map((stage) => [stage.id, stage]))
  if (byId.size !== plan.stages.length || !byId.has(plan.entryStageId)) {
    throw new Error('pipeline_stage_identity_invalid')
  }
  const parallelChildren = validateWorkflowParallelPlan(plan, byId)
  validatePipelineRouting(plan, pins, {
    properties: (schema) => assertObjectSchema(schema, plan.$defs).properties,
    isAssignable: (source, destination) => dataSchemaAssignable(source, destination, plan.$defs)
  })
  const groups = new Map<string, boolean>()
  for (const stage of plan.stages) {
    if (stage.kind === 'model' && stage.executor.session.kind === 'reuse') {
      const id = stage.executor.session.groupId
      if (groups.has(id) && groups.get(id) !== stage.independent) {
        throw new Error('pipeline_review_not_independent')
      }
      groups.set(id, stage.independent)
    }
    if (!parallelChildren.has(stage.id)) {
      try {
        validateWorkflowBindings(plan, stage.inputs, stage.inputSchema, stage.id)
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('pipeline_binding_')) {
          throw new Error(`${error.message} ${stage.id}`, { cause: error })
        }
        throw error
      }
    }
  }
  const reachable = new Set<string>()
  const pending = [plan.entryStageId]
  while (pending.length) {
    const id = pending.pop()!
    if (!reachable.has(id)) {
      reachable.add(id)
      const stage = byId.get(id)!
      pending.push(...stage.edges.flatMap(({ to }) => ('stageId' in to ? [to.stageId] : [])))
      if (isWorkflowParallelStage(stage)) {
        pending.push(...workflowParallelMemberIds(stage))
      }
    }
  }
  for (const id of byId.keys()) {
    if (!reachable.has(id)) {
      throw new Error(`pipeline_unreachable_stage ${id}`)
    }
  }
  validateWorkflowBindings(plan, plan.outputs, plan.outputSchema)
}

export function compileWorkflow(
  input: WorkflowDraft,
  version: number,
  profile: WorkflowCompilerProfile,
  snapshot: WorkflowRegistrySnapshot,
  extensions?: WorkflowCompileExtensions,
  commands?: WorkflowCommandReleases
): WorkflowEnvelope {
  assertCurrentWorkflowDocument(input)
  const draft = parseClosed(WorkflowDraft, input)
  if (profile.id !== draft.compilerProfile || profile.schemaVersion !== 3) {
    throw new Error('pipeline_compiler_profile_unavailable')
  }
  const pins = parseClosed(WorkflowProfilePins, profile.pins)
  const registryBody = parseClosed(WorkflowRegistrySnapshotBody, snapshot.body)
  if (
    digestPipelineJson(registryBody) !== snapshot.digest ||
    new Set(registryBody.manifests.map(({ id, revision }) => `${id}@${revision}`)).size !==
      registryBody.manifests.length
  ) {
    throw new Error('pipeline_registry_snapshot_invalid')
  }
  const key = WorkflowReleaseKey.parse({
    schemaVersion: 3,
    projectId: draft.projectId,
    id: draft.releaseId,
    version
  })
  validatePlan(draft.plan, pins)
  const operationStages = new Set<string>()
  for (const stage of draft.plan.stages) {
    if (stage.kind === 'model' && profile.id === PARALLEL_WORKFLOW_PROFILE.id) {
      throw new Error(`pipeline_parallel_agent_unavailable ${stage.id}`)
    }
    if (stage.kind === 'model' && stage.resultMode === 'completion') {
      validateWorkflowAgentResult(draft.plan, stage)
    }
    if (
      stage.kind === 'model' &&
      stage.resultMode !== undefined &&
      profile.id !== NATIVE_WORKFLOW_PROFILE.id &&
      profile.id !== WORKFLOW_COMMAND_PROFILE.id &&
      profile.id !== WORKFLOW_COMPOSITION_PROFILE.id &&
      profile.id !== GROUPED_WORKFLOW_PROFILE.id
    ) {
      throw new WorkflowContractUnsupported('model.resultMode@1', 'preview')
    }
    const required =
      stage.kind === 'model'
        ? 'model.pinnedChat'
        : stage.kind === 'operation'
          ? workflowCommandStage(stage)
            ? WORKFLOW_COMMAND_CAPABILITY
            : 'operation.argv'
          : 'workflow.parallel'
    if (pins.capabilities[required] !== 1) {
      throw new WorkflowContractUnsupported(
        required === 'workflow.parallel' ? PIPELINE_PARALLEL_CAPABILITY : `${required}@1`,
        'preview'
      )
    }
    if (stage.kind === 'operation') {
      if (workflowCommandStage(stage)) {
        continue
      }
      operationStages.add(stage.id)
      const pin = Object.hasOwn(draft.operations, stage.id) ? draft.operations[stage.id] : undefined
      if (
        !pin ||
        !registryBody.manifests.some(
          ({ id, revision, digest }) =>
            id === pin.id && revision === pin.revision && digest === pin.digest
        )
      ) {
        throw new Error(`pipeline_operation_manifest_unavailable ${stage.id}`)
      }
      if (!extensions) {
        throw new WorkflowContractUnsupported('operation.argv@1', 'preview')
      }
      extensions.validateOperation(stage, pin, draft.plan, snapshot)
    }
  }
  if (operationStages.size !== Object.keys(draft.operations).length) {
    throw new Error('pipeline_operation_pin_invalid')
  }
  const body = compileWorkflowCommandBody(draft, key, pins, commands) ?? {
    key,
    pins: { ...pins, operations: draft.operations },
    plan: draft.plan
  }
  if (profile.id === WORKFLOW_MIXED_PROFILE.id || isWorkflowMixedProfile(body.pins)) {
    if (profile.id !== WORKFLOW_MIXED_PROFILE.id) {
      throw new Error('pipeline_compiler_profile_unavailable')
    }
    workflowMixedStages(body, 'preview')
  }
  const envelope = { body, digest: digestPipelineJson(body) }
  encodePipelineJson(envelope)
  return envelope
}

export function verifyWorkflowEnvelope(
  raw: unknown,
  expected: { key: WorkflowEnvelope['body']['key']; digest: string }
) {
  if (pipelineJsonObject(raw)) {
    assertCurrentWorkflowDocument(raw.body)
  }
  const envelope = parseClosed(WorkflowEnvelope, raw)
  if (
    encodePipelineJson(envelope.body.key) !== encodePipelineJson(expected.key) ||
    envelope.digest !== expected.digest ||
    digestPipelineJson(envelope.body) !== expected.digest
  ) {
    throw new Error('pipeline_definition_digest_mismatch')
  }
  return envelope
}
