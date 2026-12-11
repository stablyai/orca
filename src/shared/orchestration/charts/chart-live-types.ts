import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { OrchestrationChartBlueprint } from './chart-schema'

export const ChartSetupSeatStatusSchema = lazyZodSchema(() =>
  z.enum(['waiting', 'sent', 'ready', 'needs_you', 'failed'])
)
export type ChartSetupSeatStatus = z.infer<typeof ChartSetupSeatStatusSchema>

export const ChartSeatLiveStatusSchema = lazyZodSchema(() =>
  z.enum(['waiting', 'starting', 'running', 'needs_you', 'idle', 'done', 'failed', 'vacant'])
)
export type ChartSeatLiveStatus = z.infer<typeof ChartSeatLiveStatusSchema>

export const ChartSeatOpenTargetSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('chat'), sessionId: z.string(), worktreeId: z.string() }),
    z.object({ kind: z.literal('terminal'), handle: z.string() }),
    z.object({ kind: z.literal('dispatch'), address: z.string() })
  ])
)
export type ChartSeatOpenTarget = z.infer<typeof ChartSeatOpenTargetSchema>

export const ChartSetupSeatReceiptSchema = lazyZodSchema(() =>
  z.object({
    seatId: z.string(),
    role: z.string(),
    agentId: z.string(),
    status: ChartSetupSeatStatusSchema,
    taskId: z.string().optional(),
    dispatchId: z.string().optional(),
    instructions: z.string().optional(),
    error: z.string().optional(),
    openTarget: ChartSeatOpenTargetSchema.optional()
  })
)
export type ChartSetupSeatReceipt = z.infer<typeof ChartSetupSeatReceiptSchema>

export type ChartSeatLiveState = {
  seatId: string
  role: string
  agentId: string
  model?: string
  status: ChartSeatLiveStatus
  taskId?: string
  dispatchId?: string
  agentHandle?: string
  orcaSessionId?: string
  progressNote?: string
  progressUpdatedAt?: string
  orphanedBranch?: boolean
  vacantReason?: string
  openTarget?: ChartSeatOpenTarget
  pendingApprovalsCount: number
  pendingGateId?: string
}

export type ChartEdgeLiveState = {
  edgeId: string
  activePulse: boolean
  lastHopAt?: string
  rejectCount: number
  maxRejectRounds?: number
  escalatedGateId?: string
  quarantined: boolean
}

export type ChartRefusalRecord = {
  id: string
  runId: string
  fromSeatId: string | null
  toSeatId: string | null
  fromHandle: string
  toHandle: string
  attemptedAction: string
  expectedRoute: string
  reason: string
  createdAt: string
}

export type ChartRunSummary = {
  runId: string
  chartId: string | null
  chartName: string
  shape: 'hierarchy' | 'pipeline'
  objective: string
  createdAt: string
  updatedAt: string
  activeSeatCount: number
  refusalCount: number
}

export type ChartRunSnapshot = {
  revision: number
  runId: string
  objective: string
  blueprint: OrchestrationChartBlueprint
  seats: ChartSeatLiveState[]
  edges: ChartEdgeLiveState[]
  refusals: ChartRefusalRecord[]
  createdAt: string
  updatedAt: string
}

export type ChartRunStreamFrame =
  | { type: 'begin' }
  | { type: 'snapshot'; snapshot: ChartRunSnapshot }
  | { type: 'end' }
