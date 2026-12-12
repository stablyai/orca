import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { z } from 'zod'
import { OptionsParams } from './structured-agent-session-params'

// `worktree` is a selector (`id:<workspaceId>`, `path:<dir>`, ...) the host resolves to its project.
export const MoveParams = lazyZodSchema(() =>
  OptionsParams.extend({ worktree: z.string().min(1).max(4096) }).strict()
)
