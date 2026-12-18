import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { SessionId } from './structured-agent-session-identifiers'

/** Recheck the latest Orca-interrupted turn before continuing; stale or repeated clicks send nothing. */
export const ContinueInterruptedParams = lazyZodSchema(() =>
  z.object({ sessionId: SessionId, turnItemId: z.string().min(1).max(1024) }).strict()
)

/** Start the chat's next turn in a fresh session of the same agent; the host refuses unless idle. */
export const RecreateProviderSessionParams = lazyZodSchema(() =>
  z.object({ sessionId: SessionId }).strict()
)
