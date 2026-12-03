import * as z from 'zod'
import {
  WorkflowJsonText,
  WorkflowReleaseKey,
  workflowId,
  workflowDigest,
  workflowRevision
} from '../pipelines/v3/workflow-contract'
import { WorkflowAuthorSelection } from '../pipelines/v3/workflow-authoring-contract'
import { WorkflowRefinementInput } from '../pipelines/v3/workflow-refinement-contract'

const scope = {
  projectId: workflowId,
  expectedRuntimeId: z.string().min(1).max(256).optional()
}
const identity = { ...scope, draftId: workflowId }
export const WorkflowDiscoveryParams = z.strictObject({
  ...scope,
  projectId: scope.projectId.optional(),
  authorAgent: workflowId.optional(),
  authorModels: z
    .strictObject({
      selectedModel: z.string().min(1).max(256).optional(),
      refresh: z.literal(true).optional()
    })
    .optional()
})
export const WorkflowDraftLoadParams = z.strictObject(identity)
export const WorkflowDraftListParams = z.strictObject({
  ...scope,
  after: workflowId.optional()
})
export const WorkflowReleaseListParams = z.strictObject({
  ...scope,
  after: z.strictObject({ id: workflowId, version: workflowRevision }).optional()
})
export const WorkflowReleaseReadParams = z.strictObject({
  ...scope,
  key: WorkflowReleaseKey,
  digest: workflowDigest,
  forWorkspaceCreate: z.boolean().optional()
})
export const WorkflowDraftSaveParams = z.strictObject({
  ...scope,
  requestId: workflowId,
  expectedRevision: z.number().int().min(0),
  document: WorkflowJsonText
})
export const WorkflowGenerateParams = z.strictObject({
  ...identity,
  releaseId: workflowId,
  description: z
    .string()
    .min(1)
    .max(4000)
    .refine((value) => Boolean(value.trim())),
  author: WorkflowAuthorSelection,
  refinement: WorkflowRefinementInput.optional()
})
const workspace = {
  workspaceId: z.string().min(1).max(4096),
  workspaceInstanceId: z.string().min(1).max(256)
}
export const WorkflowPreviewParams = z.strictObject({
  ...identity,
  expectedRevision: workflowRevision,
  workspace: z.strictObject(workspace).optional(),
  inputs: WorkflowJsonText.optional()
})
export const WorkflowPublishParams = z.strictObject({
  ...scope,
  expectedRuntimeId: z.string().min(1).max(256),
  requestId: workflowId,
  previewId: workflowDigest
})
export const WorkflowRunParams = z.strictObject({
  ...scope,
  ...workspace,
  key: WorkflowReleaseKey,
  digest: workflowDigest,
  requestId: workflowId,
  inputs: WorkflowJsonText
})
export const WorkflowRunStatusParams = z.strictObject({
  ...scope,
  runId: workflowId,
  expectedInstanceId: workspace.workspaceInstanceId.optional()
})
export const WorkflowWorkspaceRecoveryParams = z.strictObject({
  ...scope,
  ...workspace,
  expectedRuntimeId: z.string().min(1).max(256),
  creationId: workflowId,
  setupConfirmed: z.literal(true).optional()
})
export type WorkflowPublishParams = z.infer<typeof WorkflowPublishParams>
