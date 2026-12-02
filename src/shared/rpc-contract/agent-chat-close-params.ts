import * as z from 'zod'
import { isOrcaSessionId, type OrcaSessionId } from '../agent-session/identity/orca-session-address'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

const caller = () => ({
  callerSessionId: z
    .custom<OrcaSessionId>((id) => typeof id === 'string' && isOrcaSessionId(id))
    .optional(),
  botToken: z.string().min(1).max(512).optional(),
  probe: z.boolean().optional()
})

export const AgentCloseParams = lazyZodSchema(() =>
  z.strictObject({
    ...caller(),
    state: z.literal('done'),
    olderThanMs: z.number().int().positive()
  })
)

export const BotChatCloseParams = lazyZodSchema(() =>
  z.strictObject({
    ...caller(),
    sessionId: z.custom<OrcaSessionId>((id) => typeof id === 'string' && isOrcaSessionId(id)),
    expectPane: z.string().min(1).max(256).optional(),
    expectUpdatedAt: z.number().int().nonnegative().optional()
  })
)
