import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { Identifier, SessionId } from './structured-agent-session-identifiers'

export const HookReviewParams = lazyZodSchema(() =>
  z.discriminatedUnion('action', [
    z.object({ sessionId: SessionId, action: z.literal('list') }).strict(),
    z
      .object({
        sessionId: SessionId,
        action: z.literal('trust'),
        reviewId: z.uuid(),
        hookKey: Identifier('Invalid hook key', 8192)
      })
      .strict()
  ])
)
