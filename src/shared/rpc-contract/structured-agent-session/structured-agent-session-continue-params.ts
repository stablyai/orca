import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { Identifier, SessionId } from './structured-agent-session-identifiers'

/** Recheck the latest Orca-interrupted turn before continuing; stale or repeated clicks send nothing. */
export const ContinueInterruptedParams = lazyZodSchema(() =>
  z.object({ sessionId: SessionId, turnItemId: z.string().min(1).max(1024) }).strict()
)

/** The host loads the message itself; a stale or repeated click sends nothing. */
export const RetryRejectedSendParams = lazyZodSchema(() =>
  z
    .object({ sessionId: SessionId, clientMessageId: Identifier('Invalid client message id') })
    .strict()
)
