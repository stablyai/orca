import { encodePipelineJson, type PipelineJsonObject } from './canonical-json'
import { assertObjectSchema } from './data-schema'
import type {
  WorkflowEnvelope,
  WorkflowPlan,
  WorkflowReleaseKey,
  WorkflowStage
} from './workflow-contract'
import type { WorkflowAcceptedVisit } from './workflow-bindings'

export type WorkflowPreviewReceipt = {
  projectId: string
  draftId: string
  draftRevision: number
  compilerProfile: string
  registrySnapshotDigest: string
  key: WorkflowReleaseKey
  compiledDigest: string
}

export type WorkflowPublishReceipt = {
  requestId: string
  preview: WorkflowPreviewReceipt
}

export type WorkflowPreviewResult = {
  contractVersion: 3
  previewId: string
  receipt: WorkflowPreviewReceipt
  plan: WorkflowPlan
  commands?: WorkflowEnvelope['body']['commands']
  changes: WorkflowChange[]
  stages: (WorkflowStageTargetPreview & { stageId: string })[]
}

export type WorkflowRunPin = {
  key: WorkflowReleaseKey
  digest: string
}

export type WorkflowStageTargetPreview<TargetPin extends PipelineJsonObject = PipelineJsonObject> =
  | { state: 'available'; executor: string; target: string; targetPin?: TargetPin }
  | { state: 'unavailable'; executor?: string; target?: string; reason: string }

export type WorkflowStageRuntime<
  Kind extends WorkflowStage['kind'] = WorkflowStage['kind'],
  TargetPin extends PipelineJsonObject = PipelineJsonObject
> = {
  previewTarget: (
    stage: Extract<WorkflowStage, { kind: Kind }>,
    pin: WorkflowRunPin,
    workspace: { id: string; instanceId: string; projectId: string; hostId: string },
    runInput?: PipelineJsonObject
  ) => WorkflowStageTargetPreview<TargetPin> | Promise<WorkflowStageTargetPreview<TargetPin>>
}

export type WorkflowBoundInputs = {
  values: PipelineJsonObject
  predecessors: readonly WorkflowAcceptedVisit[]
}

export type WorkflowChange = {
  area: 'plan' | 'parameters' | 'stage' | 'transition' | 'review'
  id: string
  change: 'added' | 'removed' | 'changed'
}

function changed(before: unknown, after: unknown) {
  return before === undefined || after === undefined
    ? before !== after
    : encodePipelineJson(before) !== encodePipelineJson(after)
}

function review(stage: WorkflowStage) {
  return {
    ownerGate: stage.acceptance.ownerGate,
    ...(stage.kind === 'model'
      ? {
          independent: stage.independent,
          session: stage.executor.session
        }
      : {})
  }
}

function stageDefinition(stage: WorkflowStage) {
  if (stage.kind === 'model') {
    const {
      edges: _edges,
      acceptance: _acceptance,
      independent: _independent,
      executor,
      ...value
    } = stage
    const { session: _session, ...model } = executor
    return { ...value, executor: model }
  }
  const { edges: _edges, acceptance: _acceptance, ...value } = stage
  return value
}

export function diffWorkflowPlan(
  previous: WorkflowEnvelope | undefined,
  proposed: WorkflowEnvelope
) {
  const before = previous?.body.plan
  const after = proposed.body.plan
  const changes: WorkflowChange[] = []
  const add = (area: WorkflowChange['area'], id: string, old: unknown, next: unknown) => {
    if (changed(old, next)) {
      changes.push({
        area,
        id,
        change: old === undefined ? 'added' : next === undefined ? 'removed' : 'changed'
      })
    }
  }
  const stages = (plan?: WorkflowPlan) => new Map(plan?.stages.map((stage) => [stage.id, stage]))
  const oldStages = stages(before)
  const nextStages = stages(after)
  for (const id of new Set([...oldStages.keys(), ...nextStages.keys()])) {
    const old = oldStages.get(id)
    const next = nextStages.get(id)
    add(
      'stage',
      id,
      old && { stage: stageDefinition(old), command: previous?.body.commands?.[id] ?? null },
      next && { stage: stageDefinition(next), command: proposed.body.commands?.[id] ?? null }
    )
    add('review', id, old && review(old), next && review(next))
    const oldEdges = new Map(old?.edges.map((edge, index) => [edge.id, { edge, index }]))
    const nextEdges = new Map(next?.edges.map((edge, index) => [edge.id, { edge, index }]))
    for (const edge of new Set([...oldEdges.keys(), ...nextEdges.keys()])) {
      add('transition', `${id}/${edge}`, oldEdges.get(edge), nextEdges.get(edge))
    }
  }
  const oldParams = before && assertObjectSchema(before.inputSchema, before.$defs)
  const nextParams = assertObjectSchema(after.inputSchema, after.$defs)
  const keys = new Set([
    ...Object.keys(oldParams?.properties ?? {}),
    ...Object.keys(nextParams.properties)
  ])
  const parameter = (params: typeof oldParams, key: string) =>
    params && Object.hasOwn(params.properties, key)
      ? { schema: params.properties[key], required: params.required.has(key) }
      : undefined
  for (const key of keys) {
    add('parameters', key, parameter(oldParams, key), parameter(nextParams, key))
  }
  add('plan', 'Run input schema', before?.inputSchema, after.inputSchema)
  add('plan', 'Shared schemas', before?.$defs, after.$defs)
  add('plan', 'Run exports', before && { schema: before.outputSchema, bindings: before.outputs }, {
    schema: after.outputSchema,
    bindings: after.outputs
  })
  add('plan', 'Entry stage', before?.entryStageId, after.entryStageId)
  add(
    'plan',
    'Stage order',
    before?.stages.map(({ id }) => id),
    after.stages.map(({ id }) => id)
  )
  add('plan', 'Visit limit', before?.maxVisits, after.maxVisits)
  add('plan', 'Workspace isolation', before?.workspaceIsolation, after.workspaceIsolation)
  add('plan', 'Completion policy', before?.completionPolicy, after.completionPolicy)
  add('plan', 'Implementation pins', previous?.body.pins, proposed.body.pins)
  return changes
}
