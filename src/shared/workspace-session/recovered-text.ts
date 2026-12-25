import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** An unsaved text of a missing workspace that a file of its own holds now. */
export type RecoveredText = { worktreeId: string; filePath: string; content: string }

export const recoveredTextsSchema = lazyZodSchema(() =>
  z.array(z.object({ worktreeId: z.string(), filePath: z.string(), content: z.string() }))
)
