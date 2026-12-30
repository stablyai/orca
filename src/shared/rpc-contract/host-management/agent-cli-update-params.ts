import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { AGENT_CLI_UPDATE_AGENTS } from '../../agent-launch/installation/agent-cli-update'

// Not strict, and unknown names are dropped, so a newer client's list never fails an older host.
export const AgentCliUpdateCheckParams = lazyZodSchema(() =>
  z.object({
    agents: z.array(z.string()).max(64).optional(),
    refreshModelList: z.boolean().optional()
  })
)

export const AgentCliUpdateRunParams = lazyZodSchema(() =>
  z
    .strictObject({
      agent: z.enum(AGENT_CLI_UPDATE_AGENTS),
      sessionId: z.string().min(1).max(256).optional(),
      retryMessageId: z.string().min(1).max(256).optional()
    })
    .refine(
      ({ agent, sessionId, retryMessageId }) =>
        (!sessionId || agent === 'claude') && (!retryMessageId || !!sessionId)
    )
)

const requestId = lazyZodSchema(() => z.string().trim().min(1).max(128))
export const AgentCliAutoPlanParams = lazyZodSchema(() =>
  z.strictObject({ agent: z.literal('claude') })
)
export const AgentCliAutoRunParams = lazyZodSchema(() =>
  z.strictObject({
    agent: z.enum(AGENT_CLI_UPDATE_AGENTS),
    requestId,
    retryOfRequestId: requestId.optional(),
    targetVersion: z
      .string()
      .max(64)
      .regex(/^\d+\.\d+\.\d+$/)
  })
)
export const AgentCliAutoResultParams = lazyZodSchema(() => z.strictObject({ requestId }))
export type AutoRunRequest = z.infer<typeof AgentCliAutoRunParams>

export const AgentCliConsentGetParams = lazyZodSchema(() => z.strictObject({}))
export const AgentCliConsentSetParams = lazyZodSchema(() =>
  z.strictObject({
    mode: z.enum(['off', 'remind', 'auto']),
    expectedRevision: z.uuid()
  })
)
