import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const MAX_SELECTOR_LENGTH = 32_768

export const SignInAgentParams = lazyZodSchema(() =>
  z
    .object({
      worktree: z.string().min(1).max(MAX_SELECTOR_LENGTH),
      agent: z.string().min(1).max(64),
      account: z.enum(['managed', 'system']).optional(),
      remote: z.boolean(),
      mutationId: z.string().min(1).max(128),
      retry: z.boolean().optional(),
      targetGroupId: z.string().min(1).max(512).optional()
    })
    .strict()
)

export const SignInAgentOutputParams = lazyZodSchema(() =>
  z.object({ ptyId: z.string().min(1).max(512) }).strict()
)
