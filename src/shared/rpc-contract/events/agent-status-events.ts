import { z } from 'zod'
import { AGENT_STATUS_STATES } from '../../agent-status/contracts/agent-status-types'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const AGENT_STATUS_EVENT_TYPE = 'agent.status.changed' as const
export const MAX_AGENT_STATUS_EVENT_BATCH_SIZE = 64

const AgentStatusEventRecordSchema = lazyZodSchema(() =>
  z.object({
    type: z.literal(AGENT_STATUS_EVENT_TYPE),
    payload: z.object({
      workspaceId: z.string().min(1).max(2048),
      terminalId: z.string().min(1).max(1024).optional(),
      state: z.enum(AGENT_STATUS_STATES),
      receivedAt: z.number().finite().positive()
    })
  })
)

export const AgentStatusEventStartSchema = lazyZodSchema(() =>
  z.object({
    worktree: z.string().trim().min(1).max(2048).optional(),
    terminal: z.string().trim().min(1).max(512).optional()
  })
)

export const AgentStatusEventSubscriptionSchema = lazyZodSchema(() =>
  z.object({ subscriptionId: z.uuid() })
)

export const AgentStatusEventBatchSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('events'),
      events: z.array(AgentStatusEventRecordSchema).max(MAX_AGENT_STATUS_EVENT_BATCH_SIZE)
    }),
    z.object({ kind: z.literal('lost') })
  ])
)

export type AgentStatusEventRecord = z.infer<typeof AgentStatusEventRecordSchema>
export type AgentStatusEventBatch = z.infer<typeof AgentStatusEventBatchSchema>
