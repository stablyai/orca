import { lazyZodSchema } from '../schema/lazy-zod-schema'
import * as z from 'zod'
import { AutomationSchedule } from './automations/automation-params'
import { isKnownTimeZone } from '../automations/scheduling/automation-schedule-calendar'
import {
  PipelineGitHubPrScope,
  PipelineTriggerRefused,
  PipelineV2TriggerTarget,
  PipelineV3TriggerTarget
} from '../pipelines/pipeline-trigger-contract'
import { pipelineV2Id } from '../pipelines/v2/pipeline-v2-values'

export const PIPELINE_TRIGGER_METHODS = {
  run: 'pipeline.v2.trigger.run',
  bind: 'pipeline.v2.trigger.bind'
} as const

export const PIPELINE_V3_TRIGGER_METHODS = {
  run: 'pipeline.v3.trigger.run',
  bind: 'pipeline.v3.trigger.bind'
} as const

const runScope = {
  requestId: pipelineV2Id,
  expectedRuntimeId: pipelineV2Id.optional()
}

const bindScope = {
  name: lazyZodSchema(() => z.string().trim().min(1).max(128)),
  source: lazyZodSchema(() =>
    z.discriminatedUnion('kind', [
      z.strictObject({
        kind: z.literal('schedule'),
        rrule: AutomationSchedule,
        dtstart: z.number().int().nonnegative(),
        timezone: z.string().refine(isKnownTimeZone).optional()
      }),
      PipelineGitHubPrScope.extend({
        kind: z.literal('github-pr'),
        event: pipelineV2Id,
        botId: pipelineV2Id
      })
    ])
  )
}

export const PipelineTriggerRunParams = PipelineV2TriggerTarget.extend(runScope)
export const PipelineTriggerBindParams = lazyZodSchema(() =>
  PipelineTriggerRunParams.extend(bindScope)
)
export const PipelineV3TriggerRunParams = PipelineV3TriggerTarget.extend(runScope)
export const PipelineV3TriggerBindParams = lazyZodSchema(() =>
  PipelineV3TriggerRunParams.extend(bindScope)
)

export const PipelineTriggerBindResult = lazyZodSchema(() =>
  z.union([
    z.strictObject({ status: z.literal('bound'), automationId: pipelineV2Id }),
    PipelineTriggerRefused
  ])
)
