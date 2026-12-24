import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { SessionId } from './structured-agent-session-identifiers'

export const ClaudeSessionAccountParams = lazyZodSchema(() =>
  z.strictObject({
    sessionId: SessionId,
    choose: z
      .strictObject({
        account: z
          .strictObject({
            accountId: z
              .string()
              .regex(/^[a-zA-Z0-9_-]{1,200}$/)
              .nullable()
          })
          .nullable(),
        expectedFence: z.number().int().nonnegative()
      })
      .optional()
  })
)
