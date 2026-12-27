import { z } from 'zod'
import { normalizeClaudeAccountBinding } from '../../agent-accounts/claude/claude-account-binding'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** A saved Claude account of the executing host, named for one chat. */
export const ClaudeAccountBindingParams = lazyZodSchema(() =>
  z
    .object({ kind: z.literal('managed'), accountId: z.string().min(1).max(512) })
    .strict()
    .refine((value) => normalizeClaudeAccountBinding(value) !== null, 'Invalid account id')
)
