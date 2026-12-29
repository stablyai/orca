import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { AGENT_STATUS_STATES } from '../agent-status/contracts/agent-status-types'
import {
  AGENT_READ_MAX_LIMIT,
  AGENT_WAIT_MAX_MS
} from '../agent-conversations/agent-conversation-contracts'
import { isOrchestrationRetryRequestId } from '../orchestration/orchestration-retry-request-id'
import { requiredString } from './rpc-param-primitives'

// Not strict: a newer CLI's filters must not break an older host's list.
export const AgentListParams = lazyZodSchema(() =>
  z.object({
    worktreeId: z.string().min(1).optional(),
    state: z.enum(AGENT_STATUS_STATES).optional()
  })
)

export const AgentShowParams = lazyZodSchema(() =>
  z.object({
    id: requiredString('Missing agent ID')
  })
)

export const AgentReadParams = lazyZodSchema(() =>
  z.object({
    id: requiredString('Missing agent ID'),
    limit: z.number().int().positive().max(AGENT_READ_MAX_LIMIT).optional()
  })
)

export const AgentSendParams = lazyZodSchema(() =>
  z.object({
    id: requiredString('Missing agent ID'),
    text: requiredString('Missing message text'),
    /** Steer the running turn instead of queueing behind it. */
    now: z.boolean().optional()
  })
)

const ownerKey = requiredString('Missing owner control key')

export const PermissionListParams = lazyZodSchema(() => z.object({ key: ownerKey }))

export const PermissionAnswerParams = lazyZodSchema(() =>
  z.object({
    id: requiredString('Missing permission ID'),
    key: ownerKey,
    // No allow-for-session: every request is answered by itself.
    decision: z.enum(['allow', 'deny'])
  })
)

export const AgentWaitParams = lazyZodSchema(() =>
  z.object({
    requestId: z
      .string()
      .refine(
        isOrchestrationRetryRequestId,
        'The receipt is the request ID `orca agent send` printed'
      ),
    timeoutMs: z.number().int().positive().max(AGENT_WAIT_MAX_MS).optional()
  })
)
