import * as z from 'zod'
import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../agent-launch/catalog/tui-agent-config'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isValidChartSlug } from './chart-slug'

export const ChartShapeSchema = lazyZodSchema(() => z.enum(['hierarchy', 'pipeline']))
export type ChartShape = z.infer<typeof ChartShapeSchema>

export const ChartWorkspaceModeSchema = lazyZodSchema(() =>
  z.enum(['current', 'new-child', 'new-top-level', 'existing'])
)
export type ChartWorkspaceMode = z.infer<typeof ChartWorkspaceModeSchema>

export const ChartSeatAgentSchema = lazyZodSchema(() =>
  z.union([
    z.literal('auto'),
    z.custom<TuiAgent>((value) => isTuiAgent(value), { message: 'Unknown Orca agent id' })
  ])
)
export type ChartSeatAgent = z.infer<typeof ChartSeatAgentSchema>

export const ChartPositionSchema = lazyZodSchema(() =>
  z.object({
    x: z.number().finite(),
    y: z.number().finite()
  })
)
export type ChartPosition = z.infer<typeof ChartPositionSchema>

export const ChartSeatSchema = lazyZodSchema(() =>
  z.object({
    id: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-zA-Z0-9_-]+$/, 'Seat id may contain letters, digits, _ or - only'),
    role: z.string().trim().min(1).max(80),
    agentId: ChartSeatAgentSchema,
    model: z.string().trim().min(1).max(160).optional(),
    effort: z.string().trim().min(1).max(32).optional(),
    brief: z.string().max(8000).default(''),
    workspaceMode: ChartWorkspaceModeSchema.default('current'),
    existingWorkspaceId: z.string().trim().min(1).max(200).optional(),
    remoteRepoId: z.string().trim().min(1).max(200).optional(),
    hostEnvironmentId: z.string().trim().min(1).max(120).optional(),
    keepOpen: z.boolean().optional(),
    chainEndsHere: z.boolean().optional(),
    position: ChartPositionSchema.default({ x: 0, y: 0 })
  })
)
export type ChartSeat = z.infer<typeof ChartSeatSchema>

export const ChartEdgeKindSchema = lazyZodSchema(() => z.enum(['manages', 'handoff']))
export type ChartEdgeKind = z.infer<typeof ChartEdgeKindSchema>

export const ChartQualityGateSchema = lazyZodSchema(() =>
  z.object({
    enabled: z.boolean(),
    maxRejectRounds: z.number().int().min(1).max(5).default(2),
    criteria: z.string().max(2000).optional()
  })
)
export type ChartQualityGate = z.infer<typeof ChartQualityGateSchema>

export const ChartEdgeSchema = lazyZodSchema(() =>
  z.object({
    id: z.string().min(1).max(64),
    source: z.string().min(1).max(64),
    target: z.string().min(1).max(64),
    kind: ChartEdgeKindSchema,
    gate: ChartQualityGateSchema.optional()
  })
)
export type ChartEdge = z.infer<typeof ChartEdgeSchema>

export const ChartScopeSchema = lazyZodSchema(() => z.enum(['profile', 'project']))
export type ChartScope = z.infer<typeof ChartScopeSchema>

export const OrchestrationChartBlueprintSchema = lazyZodSchema(() =>
  z.object({
    schemaVersion: z.literal(1).default(1),
    id: z.string().min(1).max(120),
    slug: z.string().refine(isValidChartSlug, 'Invalid chart slug'),
    name: z.string().trim().min(1).max(120),
    shape: ChartShapeSchema,
    scope: ChartScopeSchema.default('profile'),
    projectId: z.string().min(1).max(200).optional(),
    seats: z.array(ChartSeatSchema).max(32),
    edges: z.array(ChartEdgeSchema).max(64),
    updatedAt: z.string().min(1)
  })
)
export type OrchestrationChartBlueprint = z.infer<typeof OrchestrationChartBlueprintSchema>

export function expectedEdgeKindForShape(shape: ChartShape): ChartEdgeKind {
  switch (shape) {
    case 'hierarchy':
      return 'manages'
    case 'pipeline':
      return 'handoff'
  }
}
