import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** The current location of a chat after a workspace move or explicit history link. */
export type AiVaultSessionMovedTo = {
  /** As a terminal starts there: `D:\…`. */
  cwd: string
  /** As the agent names it, identical to cwd for native moves. */
  cwdInDistro: string
  /** On a search hit: the command line that resumes there, for the shell its agent runs in. */
  resumeCommand?: string
}

// A malformed value still says the folder moved, so it asks rather than starting in the old one.
export const AiVaultSessionMovedToSchema = lazyZodSchema(() =>
  z
    .object({
      cwd: z.string().min(1),
      cwdInDistro: z.string().min(1),
      resumeCommand: z.string().optional()
    })
    .nullable()
    .optional()
    .catch(null)
)
