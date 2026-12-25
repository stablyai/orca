import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { SessionId } from './structured-agent-session-identifiers'

export const ChatMoveSelfParams = lazyZodSchema(() =>
  z.strictObject({
    sessionId: SessionId,
    grant: z.string().length(64),
    worktree: z.string().trim().min(1).max(4096)
  })
)
