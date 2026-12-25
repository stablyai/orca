import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

const textInFile = { worktreeId: z.string(), filePath: z.string(), content: z.string() }

export type RecoveredText = { worktreeId: string; filePath: string; content: string }

/** A waiting text that a file of its own holds now; `nowIn` while only main's copy of that file keeps it. */
export type ReopenedText = RecoveredText & { nowIn?: RecoveredText }

export const reopenedTextsSchema = lazyZodSchema(() =>
  z.array(z.object({ ...textInFile, nowIn: z.object(textInFile).optional() }))
)
