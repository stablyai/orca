import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionalBoolean, OptionalString, requiredString } from '../rpc-param-primitives'
import {
  ChartScopeSchema,
  ChartShapeSchema,
  OrchestrationChartBlueprintSchema
} from '../../orchestration/charts/chart-schema'

export const ChartListParams = lazyZodSchema(() =>
  z.object({
    worktree: OptionalString,
    includeProfile: OptionalBoolean
  })
)

export const ChartGetParams = lazyZodSchema(() =>
  z.object({
    id: OptionalString,
    slug: OptionalString,
    scope: ChartScopeSchema.optional(),
    worktree: OptionalString
  })
)

export const ChartSaveParams = lazyZodSchema(() =>
  z.object({
    blueprint: OrchestrationChartBlueprintSchema,
    worktree: OptionalString,
    validateOnly: OptionalBoolean
  })
)

export const ChartDeleteParams = lazyZodSchema(() =>
  z.object({
    id: OptionalString,
    slug: OptionalString,
    scope: ChartScopeSchema.optional(),
    worktree: OptionalString
  })
)

export const ChartStartParams = lazyZodSchema(() =>
  z.object({
    chartId: OptionalString,
    slug: OptionalString,
    scope: ChartScopeSchema.optional(),
    blueprint: OrchestrationChartBlueprintSchema.optional(),
    worktree: requiredString('Missing --worktree'),
    objective: OptionalString,
    seatBriefOverrides: z.record(z.string(), z.string()).optional()
  })
)

export const ChartDraftParams = lazyZodSchema(() =>
  z.object({
    prompt: requiredString('Describe the orchestration chart'),
    shape: ChartShapeSchema,
    agentId: OptionalString,
    model: OptionalString,
    worktree: OptionalString
  })
)

export const ChartRunListParams = lazyZodSchema(() =>
  z.object({
    limit: z.number().int().min(1).max(100).optional()
  })
)

export const ChartRunReadParams = lazyZodSchema(() =>
  z.object({
    runId: requiredString('Missing runId')
  })
)

export const ChartRunSubscribeParams = lazyZodSchema(() =>
  z.object({
    runId: requiredString('Missing runId')
  })
)

export const ChartGateRejectParams = lazyZodSchema(() =>
  z.object({
    dispatch: requiredString('Missing --dispatch'),
    reason: requiredString('Missing --reason'),
    from: OptionalString,
    retryRequest: OptionalString
  })
)

export const ChartSeatRebindParams = lazyZodSchema(() =>
  z.object({
    runId: requiredString('Missing runId'),
    seatId: requiredString('Missing seatId'),
    worktree: OptionalString,
    agentId: OptionalString,
    model: OptionalString,
    effort: OptionalString,
    terminal: OptionalString
  })
)

export const ChartSeatPromoteParams = lazyZodSchema(() =>
  z.object({
    runId: requiredString('Missing runId'),
    seatId: requiredString('Missing seatId')
  })
)
