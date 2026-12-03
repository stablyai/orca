import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import * as z from 'zod'
import { DataSchema } from './data-schema'
import { PIPELINE_JSON_CODEC, PIPELINE_JSON_MAX_BYTES } from './canonical-json'
import { PIPELINE_CONDITION_EVALUATOR, PipelineEdge } from './pipeline-conditions'
import { ParallelStageExtension } from './pipeline-parallel-contracts'
import { WorkflowDraftAuthoring } from './workflow-authoring-contract'
import { WorkflowCommandDefinition } from './workflow-command-definition'

export const workflowId = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9_.:-]+$/)
)
export const workflowDigest = lazyZodSchema(() => z.string().regex(/^[0-9a-f]{64}$/))
export const workflowRevision = lazyZodSchema(() => z.number().int().positive())
export const WorkflowJsonText = lazyZodSchema(() =>
  z.strictObject({
    codec: z.literal(PIPELINE_JSON_CODEC),
    jsonText: z.string().min(1).max(PIPELINE_JSON_MAX_BYTES)
  })
)

export const WorkflowReleaseKey = lazyZodSchema(() =>
  z.strictObject({
    schemaVersion: z.literal(3),
    projectId: workflowId,
    id: workflowId,
    version: workflowRevision
  })
)
export const WorkflowManifestPin = lazyZodSchema(() =>
  z.strictObject({
    id: workflowId,
    revision: workflowRevision,
    digest: workflowDigest
  })
)
export const WorkflowProfilePins = lazyZodSchema(() =>
  z.strictObject({
    canonicalizer: z.literal(PIPELINE_JSON_CODEC),
    schema: z.literal('pipeline-plan@1'),
    dataSchema: z.literal('data-schema@1'),
    bindings: z.literal('data-bindings@1'),
    router: z.literal('pipeline-router@1'),
    conditionEvaluator: z.literal(PIPELINE_CONDITION_EVALUATOR).nullable(),
    capabilities: z.record(workflowId, workflowRevision)
  })
)
export const WorkflowPins = WorkflowProfilePins.extend({
  operations: lazyZodSchema(() => z.record(workflowId, WorkflowManifestPin))
})

const Binding = lazyZodSchema(() =>
  z.discriminatedUnion('from', [
    z.strictObject({ from: z.literal('runInput'), key: z.string(), default: z.json().optional() }),
    z.strictObject({
      from: z.literal('acceptedStage'),
      stageId: workflowId,
      visit: z.literal('causalLatest'),
      key: z.string(),
      default: z.json().optional()
    })
  ])
)
const Bindings = lazyZodSchema(() => z.record(z.string(), Binding))

const Stage = {
  id: workflowId,
  maxVisits: workflowRevision,
  inputs: Bindings,
  inputSchema: DataSchema,
  outputSchema: DataSchema,
  acceptance: lazyZodSchema(() => z.strictObject({ ownerGate: z.boolean() })),
  recovery: lazyZodSchema(() =>
    z.strictObject({
      unknown: z.literal('reconcile'),
      interrupted: z.literal('ownerRetry')
    })
  ),
  edges: lazyZodSchema(() => z.array(PipelineEdge))
}
export const WorkflowModelStage = lazyZodSchema(() =>
  z.strictObject({
    ...Stage,
    kind: z.literal('model'),
    executor: z.strictObject({
      agent: workflowId,
      model: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('default') }),
        z.strictObject({ kind: z.literal('explicit'), id: z.string().min(1).max(256) })
      ]),
      session: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('fresh') }),
        z.strictObject({ kind: z.literal('reuse'), groupId: workflowId })
      ])
    }),
    independent: z.boolean(),
    evidenceProtocol: z.literal('pinned-chat@1'),
    resultMode: z.enum(['completion', 'json']).optional(),
    prompt: z.string().min(1).max(8192)
  })
)
export const WorkflowOperationStage = lazyZodSchema(() =>
  z.strictObject({
    ...Stage,
    kind: z.literal('operation'),
    target: z.strictObject({ namespace: workflowId, selector: z.literal('runWorkspace') })
  })
)
const [Parallel, Foreach] = ParallelStageExtension.options
const WorkflowParallel = Parallel.extend(Stage)
const WorkflowForeach = Foreach.extend(Stage)
export const WorkflowStage = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    WorkflowModelStage,
    WorkflowOperationStage,
    WorkflowParallel,
    WorkflowForeach
  ])
)
export const WorkflowPlan = lazyZodSchema(() =>
  z.strictObject({
    $defs: z.record(z.string().regex(/^[a-zA-Z0-9_.-]+$/), DataSchema),
    inputSchema: DataSchema,
    outputSchema: DataSchema,
    outputs: Bindings,
    workspaceIsolation: z.literal('reuseRunWorkspace'),
    completionPolicy: z.literal('workflow_complete'),
    entryStageId: workflowId,
    maxVisits: workflowRevision,
    stages: z.array(WorkflowStage).min(1).max(64)
  })
)
export const WorkflowPublishedCommand = lazyZodSchema(() =>
  z.strictObject({
    kind: z.literal('published'),
    key: WorkflowReleaseKey,
    digest: workflowDigest,
    stageId: workflowId
  })
)
const commandDraft = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('inline'),
      definition: WorkflowCommandDefinition,
      programHint: z.string().max(128).optional()
    }),
    WorkflowPublishedCommand
  ])
)
const commandRelease = lazyZodSchema(() =>
  z.strictObject({
    definition: WorkflowCommandDefinition,
    reference: WorkflowPublishedCommand.optional()
  })
)
const commandReleases = lazyZodSchema(() => z.record(workflowId, commandRelease))
export const WorkflowEnvelope = lazyZodSchema(() =>
  z.strictObject({
    body: z.strictObject({
      key: WorkflowReleaseKey,
      pins: WorkflowPins,
      plan: WorkflowPlan,
      commands: commandReleases.optional()
    }),
    digest: workflowDigest
  })
)
const workflowDraftIdentity = {
  projectId: workflowId,
  draftId: workflowId,
  draftRevision: workflowRevision,
  releaseId: workflowId,
  compilerProfile: lazyZodSchema(() => z.string().min(1).max(128))
}
export const WorkflowDraftDocument = lazyZodSchema(() =>
  z.strictObject({
    ...workflowDraftIdentity,
    plan: z.record(z.string(), z.json()),
    operations: z.record(z.string(), z.json()),
    commands: z.record(z.string(), z.json()).optional(),
    authoring: WorkflowDraftAuthoring.optional()
  })
)
export const WorkflowDraft = lazyZodSchema(() =>
  z.strictObject({
    ...workflowDraftIdentity,
    plan: WorkflowPlan,
    operations: z.record(workflowId, WorkflowManifestPin),
    commands: z.record(workflowId, commandDraft).optional(),
    authoring: WorkflowDraftAuthoring.optional()
  })
)
export const WorkflowRegistrySnapshotBody = lazyZodSchema(() =>
  z.strictObject({
    manifests: z.array(WorkflowManifestPin)
  })
)

export type WorkflowJsonText = z.infer<typeof WorkflowJsonText>
export type WorkflowReleaseKey = z.infer<typeof WorkflowReleaseKey>
export type WorkflowManifestPin = z.infer<typeof WorkflowManifestPin>
export type WorkflowProfilePins = z.infer<typeof WorkflowProfilePins>
export type WorkflowEnvelope = z.infer<typeof WorkflowEnvelope>
export type WorkflowDraft = z.infer<typeof WorkflowDraft>
export type WorkflowDraftDocument = z.infer<typeof WorkflowDraftDocument>
export type WorkflowCommandReleases = z.infer<typeof commandReleases>
export type WorkflowPlan = z.infer<typeof WorkflowPlan>
export type WorkflowStage = z.infer<typeof WorkflowStage>
export type WorkflowParallelStage = z.infer<typeof WorkflowParallel | typeof WorkflowForeach>
export type WorkflowOperationStage = z.infer<typeof WorkflowOperationStage>
export type WorkflowBinding = z.infer<typeof Binding>
export type WorkflowRegistrySnapshotBody = z.infer<typeof WorkflowRegistrySnapshotBody>

export type WorkflowCompilerProfile = {
  id: string
  schemaVersion: 3
  pins: WorkflowProfilePins
}
export type WorkflowRegistrySnapshot = {
  body: WorkflowRegistrySnapshotBody
  digest: string
}

export type WorkflowCompileExtensions = {
  validateOperation: (
    stage: WorkflowOperationStage,
    pin: WorkflowManifestPin,
    plan: WorkflowPlan,
    snapshot: WorkflowRegistrySnapshot
  ) => void
}

export class WorkflowContractUnsupported extends Error {
  readonly code = 'pipeline_contract_unsupported'
  readonly data: { at: 'preview' | 'admission' | 'resume'; kind: 'capability'; required: string }

  constructor(required: string, at: WorkflowContractUnsupported['data']['at']) {
    super(`pipeline_contract_unsupported ${required}`)
    this.data = { at, kind: 'capability', required }
  }
}
