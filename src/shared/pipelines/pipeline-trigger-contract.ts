import { lazyZodSchema } from '../schema/lazy-zod-schema'
import * as z from 'zod'
import { GITHUB_ID_PATTERN } from '../connector-bot-github-contract'
import { PipelineV2Task } from './v2/pipeline-v2-contracts'
import { PipelineV2TemplateSelection } from './v2/pipeline-v2-template-contracts'
import { pipelineV2Digest, pipelineV2Id } from './v2/pipeline-v2-values'
import { WorkflowJsonText, WorkflowReleaseKey, workflowDigest } from './v3/workflow-contract'

export const PipelineTriggerInputs = lazyZodSchema(() => z.strictObject({ task: PipelineV2Task }))

export const PipelineV2TriggerTarget = lazyZodSchema(() =>
  z.strictObject({
    definition: PipelineV2TemplateSelection,
    inputs: PipelineTriggerInputs
  })
)
export const PipelineV3TriggerTarget = lazyZodSchema(() =>
  z.strictObject({
    definition: WorkflowReleaseKey.extend({ digest: workflowDigest }),
    inputs: WorkflowJsonText
  })
)
export type PipelineV3TriggerTarget = z.infer<typeof PipelineV3TriggerTarget>

export const PipelineTriggerTarget = lazyZodSchema(() =>
  z.union([PipelineV2TriggerTarget, PipelineV3TriggerTarget])
)
export type PipelineTriggerTarget = z.infer<typeof PipelineTriggerTarget>

export function isPipelineV3TriggerTarget(
  target: PipelineTriggerTarget
): target is PipelineV3TriggerTarget {
  return 'schemaVersion' in target.definition
}

export const PipelineGitHubPrScope = lazyZodSchema(() =>
  z.strictObject({
    installationId: z.string().regex(GITHUB_ID_PATTERN),
    repositoryId: z.string().regex(GITHUB_ID_PATTERN),
    repository: z
      .string()
      .max(256)
      .regex(/^[\w.-]+\/[\w.-]+$/)
      .transform((name) => name.toLowerCase()),
    event: z.literal('pr_opened')
  })
)
export type PipelineGitHubPrScope = z.infer<typeof PipelineGitHubPrScope>

const automationBinding = {
  repoAddedAt: lazyZodSchema(() => z.number().int().nonnegative()),
  bindingDigest: pipelineV2Digest,
  source: lazyZodSchema(() =>
    z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('schedule') }),
      PipelineGitHubPrScope.extend({
        kind: z.literal('github-pr'),
        account: pipelineV2Id,
        botId: pipelineV2Id,
        triggerId: pipelineV2Id
      })
    ])
  )
}
export const PipelineAutomationBinding = lazyZodSchema(() =>
  z.union([
    PipelineV2TriggerTarget.extend(automationBinding),
    PipelineV3TriggerTarget.extend(automationBinding)
  ])
)
export type PipelineAutomationBinding = z.infer<typeof PipelineAutomationBinding>

export const PipelineTriggerRefused = lazyZodSchema(() =>
  z.strictObject({
    status: z.literal('refused'),
    code: z.enum([
      'unsupported_host',
      'unsupported_source',
      'source_scope_mismatch',
      'unsupported_workflow',
      'grant_denied',
      'definition_unavailable',
      'invalid_inputs',
      'request_conflict'
    ])
  })
)
export const PipelineTriggerResult = lazyZodSchema(() =>
  z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('admitted'), runId: pipelineV2Id }),
    z.strictObject({ status: z.literal('reconciliation_required'), runId: pipelineV2Id }),
    PipelineTriggerRefused
  ])
)
export type PipelineTriggerResult = z.infer<typeof PipelineTriggerResult>
export type PipelineTriggerRefused = z.infer<typeof PipelineTriggerRefused>
export type PipelineTriggerRefusal = PipelineTriggerRefused['code']

export function refusePipelineTrigger(code: PipelineTriggerRefusal): PipelineTriggerRefused {
  return { status: 'refused', code }
}
