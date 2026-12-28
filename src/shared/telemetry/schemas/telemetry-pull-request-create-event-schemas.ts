import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** One per press of Create in the Pull request sidebar, from the renderer. */
export const pullRequestCreateOutcomeSchema = lazyZodSchema(() =>
  z
    .object({
      provider: z.enum(['github', 'gitlab', 'other']),
      outcome: z.enum([
        'created',
        'push_failed',
        'no_permission',
        'not_signed_in',
        'base_missing',
        'already_exists',
        'network',
        'stack_failed',
        'stopped',
        'unknown_reply'
      ]),
      draft: z.boolean(),
      // Whether this Create also had to publish the branch.
      published: z.boolean()
    })
    .strict()
)
