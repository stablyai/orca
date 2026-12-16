import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { z } from 'zod'
import { OptionsParams } from './structured-agent-session-params'

// `worktree` is a selector (`id:<workspaceId>`, `path:<dir>`, ...) the host resolves to its project.
export const MoveParams = lazyZodSchema(() =>
  OptionsParams.extend({
    worktree: z.string().min(1).max(4096),
    // Stops an idle open chat to move it; a host without agentSession.move.open.v1 rejects the field.
    closeOpen: z.boolean().optional()
  }).strict()
)
